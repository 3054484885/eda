#include "eda/range.hpp"
#include "json.hpp"
#include <cctype>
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
namespace {
struct InputError : std::runtime_error {
    explicit InputError(const char* reason) : std::runtime_error(reason) {}
};
void require(bool yes) { if (!yes) throw InputError("invalid_request"); }
void keys(const json& obj, std::initializer_list<const char*> expected) {
    require(obj.is_object() && obj.size() == expected.size());
    for (auto key : expected) require(obj.contains(key));
}
std::size_t codepoints(const std::string& s) {
    std::size_t n = 0;
    for (unsigned char c : s) if ((c & 0xc0) != 0x80) ++n;
    return n;
}
bool valid_id(const std::string& id) {
    if (codepoints(id) > 256) return false;
    for (unsigned char c : id) if (!std::isspace(c)) return true;
    return false;
}
eda::range::Quantity quantity(const json& q) {
    keys(q, {"value", "unit"});
    require(q["value"].is_string() && q["unit"].is_string());
    return {q["value"].get<std::string>(), q["unit"].get<std::string>()};
}
eda::range::Interval interval(const json& i, bool nullable) {
    keys(i, {"lower", "upper"});
    eda::range::Interval out;
    if (!i["lower"].is_null()) out.lower = quantity(i["lower"]);
    else require(nullable);
    if (!i["upper"].is_null()) out.upper = quantity(i["upper"]);
    else require(nullable);
    return out;
}
json nullable(const std::optional<std::string>& value) { return value ? json(*value) : json(nullptr); }
void emit(const eda::range::Result& r) {
    const auto& n = r.normalized;
    json out = {{"schema_version",1}, {"request_id",r.request_id}, {"status",r.status}, {"reason_codes",r.reason_codes},
        {"normalized", {{"requested_lower",nullable(n.requested_lower)}, {"requested_upper",nullable(n.requested_upper)},
                        {"available_lower",nullable(n.available_lower)}, {"available_upper",nullable(n.available_upper)}, {"unit",nullable(n.unit)}}}};
    std::cout << out.dump() << '\n';
}
}
int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::string id;
    try {
        constexpr std::size_t limit = 4 * 1024 * 1024;
        std::string input;
        char buffer[8192];
        while (std::cin) {
            std::cin.read(buffer, sizeof(buffer));
            auto count = static_cast<std::size_t>(std::cin.gcount());
            if (input.size() + count > limit) throw InputError("input_too_large");
            input.append(buffer, count);
        }
        if (std::cin.bad()) throw std::runtime_error("stdin read failure");
        struct Frame { bool object; std::set<std::string> keys; };
        std::vector<Frame> frames;
        auto callback = [&](int, json::parse_event_t event, json& parsed) {
            if (event == json::parse_event_t::object_start || event == json::parse_event_t::array_start) {
                if (frames.size() >= 32) throw InputError("depth_limit");
                frames.push_back({event == json::parse_event_t::object_start, {}});
            } else if (event == json::parse_event_t::key) {
                if (frames.empty() || !frames.back().object) throw InputError("malformed_json");
                if (!frames.back().keys.insert(parsed.get<std::string>()).second) throw InputError("duplicate_key");
            } else if (event == json::parse_event_t::object_end || event == json::parse_event_t::array_end) {
                if (frames.empty()) throw InputError("malformed_json");
                frames.pop_back();
            }
            return true;
        };
        json request;
        try { request = json::parse(input, callback); }
        catch (const json::exception&) { throw InputError("malformed_json"); }
        if (request.is_object() && request.contains("request_id") && request["request_id"].is_string()) {
            auto candidate = request["request_id"].get<std::string>();
            if (valid_id(candidate)) id = std::move(candidate);
        }
        keys(request, {"schema_version", "request_id", "requested", "available"});
        require(request["schema_version"].is_number_integer() && request["schema_version"] == 1);
        require(request["request_id"].is_string() && valid_id(request["request_id"].get<std::string>()));
        eda::range::Check check{id, interval(request["requested"], false), interval(request["available"], true)};
        eda::range::Result result;
        try { result = eda::range::evaluate(check); }
        catch (const std::invalid_argument&) { throw InputError("invalid_decimal"); }
        emit(result);
        return result.status == "invalid" ? 2 : 0;
    } catch (const InputError& e) {
        emit({id, "invalid", {e.what()}, {}});
        return 2;
    } catch (const std::exception&) {
        emit({id, "invalid", {"internal_error"}, {}});
        return 3;
    }
}
