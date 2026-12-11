#include "json.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using json = nlohmann::json;
using Box = std::array<std::int64_t, 4>;
static void need(bool value) { if (!value) throw std::runtime_error("invalid_request"); }
static void keys(const json& value, std::initializer_list<const char*> names) {
    need(value.is_object() && value.size() == names.size());
    for (auto name : names) need(value.contains(name));
}
static std::string identity(const json& value) {
    need(value.is_string()); const auto text = value.get<std::string>();
    need(!text.empty() && text.size() <= 128);
    for (unsigned char c : text) need((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
        (c >= '0' && c <= '9') || c == '_' || c == '.' || c == ':' || c == '-');
    return text;
}
static Box box(const json& value) {
    need(value.is_array() && value.size() == 4); Box result{};
    for (std::size_t i = 0; i < result.size(); ++i) {
        need(value[i].is_number_integer());
        // Compare before converting so unsigned values cannot wrap into range.
        need(value[i] >= -1000000 && value[i] <= 1000000);
        result[i] = value[i].get<std::int64_t>();
    }
    need(result[0] <= result[2] && result[1] <= result[3]); return result;
}
static bool intersects(const Box& a, const Box& b) {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}
struct Candidate { std::string id; Box bounds; };
struct Label { std::string id; std::vector<Candidate> candidates; };
int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
    try {
        std::string input; char buffer[8192];
        while (std::cin) {
            std::cin.read(buffer, sizeof(buffer)); const auto n = static_cast<std::size_t>(std::cin.gcount());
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
        const auto request = json::parse(input, callback);
        keys(request, {"schema_version", "kind", "unit", "y_axis", "obstacles", "labels"});
        need(request["schema_version"].is_number_integer() && request["schema_version"] == 1);
        need(request["kind"] == "annotation-placement-request" && request["unit"] == "0.01inch" && request["y_axis"] == "up");
        need(request["obstacles"].is_array() && request["obstacles"].size() <= 8192);
        need(request["labels"].is_array() && request["labels"].size() <= 512);
        std::vector<Box> occupied;
        for (const auto& value : request["obstacles"]) occupied.push_back(box(value));
        std::set<std::string> label_ids; std::vector<Label> labels;
        // Validate all input before computing, including candidates after a free one.
        for (const auto& value : request["labels"]) {
            keys(value, {"id", "candidates"}); Label label{identity(value["id"]), {}};
            need(label_ids.insert(label.id).second);
            need(value["candidates"].is_array() && !value["candidates"].empty() && value["candidates"].size() <= 64);
            std::set<std::string> candidate_ids;
            for (const auto& candidate : value["candidates"]) {
                keys(candidate, {"id", "box"}); auto id = identity(candidate["id"]);
                need(candidate_ids.insert(id).second); label.candidates.push_back({id, box(candidate["box"])});
            }
            labels.push_back(label);
        }
        auto placements = json::array(); bool partial = false;
        for (const auto& label : labels) {
            json chosen = nullptr;
            for (const auto& candidate : label.candidates) {
                bool blocked = false;
                for (const auto& obstacle : occupied) if (intersects(candidate.bounds, obstacle)) { blocked = true; break; }
                if (!blocked) { chosen = candidate.id; occupied.push_back(candidate.bounds); break; }
            }
            if (chosen.is_null()) partial = true;
            placements.push_back({{"id", label.id}, {"candidate_id", chosen}});
        }
        std::cout << json{{"schema_version", 1}, {"kind", "annotation-placement-result"},
            {"state", partial ? "partial" : "placed"}, {"placements", placements}}.dump() << '\n';
        return 0;
    } catch (const std::exception&) {
        std::cout << "{\"error\":\"invalid_request\"}\n"; return 2;
    }
}
