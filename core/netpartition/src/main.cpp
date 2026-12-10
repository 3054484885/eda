#include "json.hpp"
#include <iostream>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using json = nlohmann::json;
static void need(bool value) { if (!value) throw std::runtime_error("invalid_request"); }
static void keys(const json& value, std::initializer_list<const char*> names) {
    need(value.is_object() && value.size() == names.size());
    for (auto name : names) need(value.contains(name));
}
// Python str.isspace / regex \s Unicode set. Preserve all literal bytes; only
// distinguish whitespace-only identities from real identities.
static bool whitespace(unsigned int c) {
    return (c >= 9 && c <= 13) || (c >= 0x1c && c <= 0x20) || c == 0x85 ||
        c == 0xa0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
        c == 0x2028 || c == 0x2029 || c == 0x202f || c == 0x205f || c == 0x3000;
}
static std::string identity(const json& value, std::size_t budget) {
    need(value.is_string());
    auto text = value.get<std::string>(); need(!text.empty() && text.size() <= budget);
    bool nonblank = false;
    // nlohmann validates UTF-8 when parsing, so these sequences are well formed.
    for (std::size_t i = 0; i < text.size();) {
        auto c = static_cast<unsigned char>(text[i++]); unsigned int code = c;
        unsigned int rest = 0;
        if (c >= 0xf0) { code = c & 7; rest = 3; }
        else if (c >= 0xe0) { code = c & 15; rest = 2; }
        else if (c >= 0xc0) { code = c & 31; rest = 1; }
        for (unsigned int j = 0; j < rest; ++j) code = (code << 6) | (static_cast<unsigned char>(text[i++]) & 63);
        if (!whitespace(code)) nonblank = true;
    }
    need(nonblank); return text;
}
struct Endpoint { std::string id; std::optional<std::string> reference, target; };
struct Group { std::set<std::string> nets; std::vector<std::string> ids; };

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
    try {
        std::string input; char buffer[8192];
        while (std::cin) {
            std::cin.read(buffer, sizeof(buffer)); auto n = static_cast<std::size_t>(std::cin.gcount());
            need(input.size() + n <= 4 * 1024 * 1024); input.append(buffer, n);
        }
        need(!std::cin.bad());
        struct Frame { bool object; std::set<std::string> names; };
        std::vector<Frame> frames;
        auto callback = [&](int, json::parse_event_t event, json& value) {
            if (event == json::parse_event_t::object_start || event == json::parse_event_t::array_start) {
                need(frames.size() < 24); frames.push_back({event == json::parse_event_t::object_start, {}});
            } else if (event == json::parse_event_t::key) {
                need(!frames.empty() && frames.back().object);
                need(frames.back().names.insert(value.get<std::string>()).second);
            } else if (event == json::parse_event_t::object_end || event == json::parse_event_t::array_end) {
                need(!frames.empty()); frames.pop_back();
            }
            return true;
        };
        auto request = json::parse(input, callback); keys(request, {"schema_version", "endpoints"});
        need(request["schema_version"].is_number_integer() && request["schema_version"] == 1);
        const auto& values = request["endpoints"];
        need(values.is_array() && !values.empty() && values.size() <= 512);
        std::set<std::string> seen;
        std::vector<Endpoint> endpoints;
        for (const auto& value : values) {
            keys(value, {"id", "reference_net", "target_net"});
            auto name = identity(value["id"], 512); need(seen.insert(name).second);
            std::optional<std::string> reference, target;
            if (!value["reference_net"].is_null()) reference = identity(value["reference_net"], 4096);
            if (!value["target_net"].is_null()) target = identity(value["target_net"], 4096);
            endpoints.push_back({name, reference, target});
        }
        std::map<std::string, Group> by_reference, by_target;
        auto unresolved = json::array(); std::size_t compared = 0;
        for (const auto& endpoint : endpoints) {
            if (!endpoint.reference || !endpoint.target) { unresolved.push_back(endpoint.id); continue; }
            ++compared;
            auto& left = by_reference[*endpoint.reference]; left.nets.insert(*endpoint.target); left.ids.push_back(endpoint.id);
            auto& right = by_target[*endpoint.target]; right.nets.insert(*endpoint.reference); right.ids.push_back(endpoint.id);
        }
        auto split = json::array(), merged = json::array();
        for (const auto& [name, group] : by_reference) if (group.nets.size() > 1)
            split.push_back({{"reference_net", name}, {"target_nets", group.nets}, {"endpoint_ids", group.ids}});
        for (const auto& [name, group] : by_target) if (group.nets.size() > 1)
            merged.push_back({{"target_net", name}, {"reference_nets", group.nets}, {"endpoint_ids", group.ids}});
        std::string state = !split.empty() || !merged.empty() ? "different" : !unresolved.empty() ? "unresolved" : "equal";
        std::cout << json{{"schema_version", 1}, {"kind", "mapped-net-partition-comparison"}, {"state", state},
            {"endpoint_count", endpoints.size()}, {"compared_count", compared}, {"unresolved_ids", unresolved},
            {"split_groups", split}, {"merged_groups", merged}, {"electrical_verification", "not-run"}}.dump() << '\n';
        return 0;
    } catch (const std::exception&) {
        std::cout << "{\"schema_version\":1,\"status\":\"invalid\",\"reason\":\"invalid_request\"}\n";
        return 2;
    }
}
