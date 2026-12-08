#include "eda/change.hpp"
#include "eda/range.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <set>
#include <vector>

namespace eda::change {
using json = nlohmann::json;
namespace {
void require(bool b) { if (!b) throw Invalid("invalid_request"); }
void keys(const json& j, std::initializer_list<const char*> expected) {
    require(j.is_object() && j.size() == expected.size());
    for (auto key : expected) require(j.contains(key));
}
bool id_valid(const json& j) {
    if (!j.is_string()) return false;
    const auto& s = j.get_ref<const std::string&>();
    if (s.empty() || s.size() > 128) return false;
    auto alnum = [](char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'); };
    if (!alnum(s.front())) return false;
    for (char c : s) if (!alnum(c) && c != '.' && c != '_' && c != '-') return false;
    return true;
}
bool unicode_space(std::uint32_t c) {
    return (c >= 9 && c <= 13) || (c >= 0x1c && c <= 0x20) || c == 0x85 || c == 0xa0 || c == 0x1680 ||
           (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 || c == 0x202f || c == 0x205f || c == 0x3000;
}
void text(const json& j) {
    require(j.is_string());
    const auto& s = j.get_ref<const std::string&>();
    std::size_t length = 0; bool nonspace = false;
    for (std::size_t i = 0; i < s.size();) {
        auto c = static_cast<unsigned char>(s[i++]);
        std::uint32_t cp = c; int tail = 0;
        if (c >= 0xf0) { cp = c & 7; tail = 3; }
        else if (c >= 0xe0) { cp = c & 15; tail = 2; }
        else if (c >= 0xc0) { cp = c & 31; tail = 1; }
        for (int k = 0; k < tail; ++k) cp = (cp << 6) | (static_cast<unsigned char>(s[i++]) & 63);
        ++length; nonspace = nonspace || !unicode_space(cp);
    }
    require(length >= 1 && length <= 4096 && nonspace);
}
bool one_of(const json& value, std::initializer_list<const char*> choices) {
    if (!value.is_string()) return false;
    for (auto v : choices) if (value == v) return true;
    return false;
}
eda::range::Quantity quantity(const json& j) {
    keys(j, {"value", "unit"});
    require(j["value"].is_string() && one_of(j["unit"], {"V","mV","uV","A","mA","uA"}));
    return {j["value"].get<std::string>(),j["unit"].get<std::string>()};
}
void criterion(const json& j) {
    require(j.is_object() && j.contains("kind"));
    if (j["kind"] == "unimplemented") {
        keys(j, {"kind","domain","description"});
        require(one_of(j["domain"], {"cost","mechanical","manufacturing","functional","simulation","other"}));
        text(j["description"]); return;
    }
    keys(j, {"kind","parameter","requested","conditions"});
    require(j["kind"] == "range" && j["parameter"].is_string());
    auto p = j["parameter"].get<std::string>();
    require(!p.empty() && p.size() <= 128 && p.front() >= 'a' && p.front() <= 'z');
    for (char c : p) require((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_');
    keys(j["requested"], {"lower","upper"});
    auto lower = quantity(j["requested"]["lower"]), upper = quantity(j["requested"]["upper"]);
    eda::range::Interval interval{lower, upper};
    try { require(eda::range::evaluate({"precheck",interval,interval}).status == "covered"); }
    catch (const std::invalid_argument&) { throw Invalid("invalid_request"); }
    require(j["conditions"].is_object());
    for (const auto& value : j["conditions"]) {
        require(value.is_string() || value.is_boolean() || value.is_number_integer() || value.is_binary());
        if (value.is_binary()) require(!value.get_binary().empty());
        if (value.is_number_integer()) {
            if (value.is_number_unsigned()) require(value.get<std::uint64_t>() <= 9007199254740991ULL);
            else require(value.get<std::int64_t>() >= -9007199254740991LL && value.get<std::int64_t>() <= 9007199254740991LL);
        }
    }
}
void requirements(const json& j) {
    keys(j, {"schema_version","kind","requirements_id","product_intent","items"});
    require(j["schema_version"].is_number_integer() && j["schema_version"] == 1);
    require(j["kind"] == "product-requirements" && id_valid(j["requirements_id"])); text(j["product_intent"]);
    require(j["items"].is_array() && !j["items"].empty() && j["items"].size() <= 32);
    std::set<std::string> ids;
    for (const auto& item : j["items"]) {
        keys(item, {"id","priority","origin","criterion"});
        require(id_valid(item["id"]) && ids.insert(item["id"].get<std::string>()).second);
        require(one_of(item["priority"], {"required","preference"}));
        keys(item["origin"], {"kind","text"});
        require(one_of(item["origin"]["kind"], {"user-declaration","system-assumption"})); text(item["origin"]["text"]);
        if (item["origin"]["kind"] == "user-declaration")
            require(j["product_intent"].get<std::string>().find(item["origin"]["text"].get<std::string>()) != std::string::npos);
        criterion(item["criterion"]);
    }
}
std::vector<std::string> number_tokens(std::string_view input) {
    std::vector<std::string> tokens;
    bool in_string = false, escape = false;
    for (std::size_t i = 0; i < input.size(); ++i) {
        char c = input[i];
        if (in_string) { if (escape) escape = false; else if (c == '\\') escape = true; else if (c == '"') in_string = false; continue; }
        if (c == '"') { in_string = true; continue; }
        if (c == '-' || (c >= '0' && c <= '9')) {
            auto start = i;
            while (i + 1 < input.size() && std::string_view("0123456789.eE+-").find(input[i + 1]) != std::string_view::npos) ++i;
            tokens.emplace_back(input.substr(start, i - start + 1));
        }
    }
    return tokens;
}
json parse(std::string_view input) {
    if (input.size() > 4 * 1024 * 1024) throw Invalid("input_too_large");
    auto tokens = number_tokens(input); std::size_t number_index = 0;
    struct Frame { bool object; std::set<std::string> keys; };
    std::vector<Frame> stack;
    auto callback = [&](int, json::parse_event_t event, json& parsed) {
        if (event == json::parse_event_t::object_start || event == json::parse_event_t::array_start) {
            if (stack.size() >= 32) throw Invalid("depth_limit");
            stack.push_back({event == json::parse_event_t::object_start,{}});
        } else if (event == json::parse_event_t::key) {
            if (stack.empty() || !stack.back().keys.insert(parsed.get<std::string>()).second) throw Invalid("duplicate_key");
        } else if (event == json::parse_event_t::object_end || event == json::parse_event_t::array_end) stack.pop_back();
        else if (event == json::parse_event_t::value && parsed.is_number()) {
            require(number_index < tokens.size());
            const auto& token = tokens[number_index++];
            if (parsed.is_number_float()) {
                try {
                    auto number = eda::range::Decimal::parse(token);
                    require(std::isfinite(parsed.get<double>()));
                    require(number.compare(eda::range::Decimal::parse("-9007199254740991")) >= 0 && number.compare(eda::range::Decimal::parse("9007199254740991")) <= 0);
                    auto canonical = number.canonical();
                    parsed = json::binary(std::vector<std::uint8_t>(canonical.begin(),canonical.end()));
                } catch (const std::invalid_argument&) { parsed=json::binary(std::vector<std::uint8_t>{}); }
                catch (const Invalid&) { parsed=json::binary(std::vector<std::uint8_t>{}); }
            }
        }
        return true;
    };
    try { return json::parse(input.begin(),input.end(),callback); }
    catch (const json::exception&) { throw Invalid("malformed_json"); }
}
std::vector<std::string> fields(const json& a, const json& b) {
    std::vector<std::string> out;
    for (const auto* field : {"priority","origin","criterion"}) if (a[field] != b[field]) out.push_back(field);
    return out;
}
}
json failure(std::string id, std::string code) {
    return {{"schema_version",1},{"request_id",std::move(id)},{"status","invalid"},{"reason_codes",json::array({std::move(code)})},
            {"changes",json::array()},{"lock_checks",json::array()},{"global_changes",json::array()},{"recheck_requirement_ids",json::array()}};
}
json evaluate(std::string_view input) {
    auto j = parse(input); std::string id;
    if (j.is_object() && j.contains("request_id") && id_valid(j["request_id"])) id = j["request_id"].get<std::string>();
    try {
        keys(j,{"schema_version","request_id","baseline","proposed","locked_requirement_ids"});
        require(j["schema_version"].is_number_integer() && j["schema_version"] == 1 && id_valid(j["request_id"]));
        requirements(j["baseline"]); requirements(j["proposed"]);
        require(j["baseline"]["requirements_id"] == j["proposed"]["requirements_id"]);
        const auto& locked = j["locked_requirement_ids"];
        require(locked.is_array() && locked.size() <= 32);
        std::string previous;
        for (const auto& lock : locked) { require(id_valid(lock)); auto current = lock.get<std::string>(); require(previous.empty() || previous < current); previous = current; }
        std::map<std::string,json> baseline, proposed;
        json baseline_order=json::array(),proposed_order=json::array();
        for (const auto& item : j["baseline"]["items"]) { baseline[item["id"]] = item; baseline_order.push_back(item["id"]); }
        for (const auto& item : j["proposed"]["items"]) { proposed[item["id"]] = item; proposed_order.push_back(item["id"]); }
        for (const auto& lock : locked) require(baseline.contains(lock.get<std::string>()));
        auto out = failure(id,"unchanged"); out["status"]="unchanged";
        std::set<std::string> all;
        for (const auto& [key,_] : baseline) all.insert(key);
        for (const auto& [key,_] : proposed) all.insert(key);
        for (const auto& key : all) {
            std::string type; std::vector<std::string> changed;
            if (!baseline.contains(key)) { type="added"; changed={"presence"}; }
            else if (!proposed.contains(key)) { type="removed"; changed={"presence"}; }
            else { changed=fields(baseline.at(key),proposed.at(key)); if (!changed.empty()) type="modified"; }
            if (!type.empty()) out["changes"].push_back({{"requirement_id",key},{"change_type",type},{"changed_fields",changed}});
        }
        bool conflict=false,locked_changed=false,locked_removed=false;
        for (const auto& lock : locked) {
            auto key=lock.get<std::string>(); std::string status; std::vector<std::string> changed;
            if (!proposed.contains(key)) { status="removed"; changed={"presence"}; }
            else { changed=fields(baseline.at(key),proposed.at(key)); status=changed.empty()?"preserved":"changed"; }
            conflict=conflict || status!="preserved";
            locked_changed=locked_changed || status=="changed";
            locked_removed=locked_removed || status=="removed";
            out["lock_checks"].push_back({{"requirement_id",key},{"status",status},{"changed_fields",changed}});
        }
        if (j["baseline"]["product_intent"] != j["proposed"]["product_intent"]) out["global_changes"].push_back("product_intent");
        if (baseline_order != proposed_order) out["global_changes"].push_back("item_order");
        bool changed=!out["changes"].empty() || !out["global_changes"].empty();
        std::string status=conflict?"lock-conflict":changed?"changes-allowed":"unchanged";
        out["status"]=status; out["reason_codes"]=json::array();
        if (conflict) {
            if (locked_changed) out["reason_codes"].push_back("locked_item_changed");
            if (locked_removed) out["reason_codes"].push_back("locked_item_removed");
        } else out["reason_codes"].push_back(changed?"changes_allowed":"unchanged");
        if (changed) for (const auto& [key,_] : proposed) out["recheck_requirement_ids"].push_back(key);
        return out;
    } catch (const Invalid& e) { return failure(id,e.what()); }
}
}
