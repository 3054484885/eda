#include "eda/power.hpp"
#include "eda/range.hpp"
#include <array>
#include <optional>
#include <set>
#include <vector>
namespace eda::power {
using json=nlohmann::json;
using Decimal=eda::range::Decimal;
namespace {
void require(bool condition) { if (!condition) throw Invalid("invalid_request"); }
void keys(const json& j,std::initializer_list<const char*> expected) {
    require(j.is_object() && j.size()==expected.size());
    for (const auto* key:expected) require(j.contains(key));
}
bool id_valid(const json& j) {
    if (!j.is_string()) return false;
    const auto& id=j.get_ref<const std::string&>();
    auto alnum=[](char c) { return (c>='a' && c<='z') || (c>='A' && c<='Z') || (c>='0' && c<='9'); };
    if (id.empty() || id.size()>64 || !alnum(id.front())) return false;
    for (char c:id) if (!alnum(c) && c!='.' && c!='_' && c!='-') return false;
    return true;
}
json parse(std::string_view input) {
    if (input.size()>4*1024*1024) throw Invalid("input_too_large");
    std::vector<std::set<std::string>> stack;
    auto callback=[&](int,json::parse_event_t event,json& value) {
        if (event==json::parse_event_t::object_start || event==json::parse_event_t::array_start) {
            if (stack.size()>=32) throw Invalid("depth_limit");
            stack.emplace_back();
        } else if (event==json::parse_event_t::key) {
            if (stack.empty() || !stack.back().insert(value.get<std::string>()).second) throw Invalid("duplicate_key");
        } else if (event==json::parse_event_t::object_end || event==json::parse_event_t::array_end) stack.pop_back();
        return true;
    };
    try { return json::parse(input.begin(),input.end(),callback); }
    catch (const json::exception&) { throw Invalid("malformed_json"); }
}
std::optional<Decimal> quantity(const json& j,char dimension) {
    if (j.is_null()) return {};
    keys(j,{"value","unit"});
    require(j["value"].is_string() && j["unit"].is_string());
    Decimal number;
    try { number=Decimal::parse(j["value"].get_ref<const std::string&>()); }
    catch (const std::invalid_argument&) { throw Invalid("invalid_decimal"); }
    auto unit=j["unit"].get<std::string>();
    int power=0; char actual=0;
    if (unit=="V") actual='V';
    else if (unit=="mV") { actual='V';power=-3; }
    else if (unit=="uV") { actual='V';power=-6; }
    else if (unit=="A") actual='A';
    else if (unit=="mA") { actual='A';power=-3; }
    else if (unit=="uA") { actual='A';power=-6; }
    else throw Invalid("unsupported_unit");
    if (actual!=dimension) throw Invalid("dimension_mismatch");
    number=number.scaled(power);
    if (number.compare(Decimal::parse("0"))<0) throw Invalid("negative_dc_value");
    return number;
}
constexpr std::array<const char*,6> names={"source_voltage_lower","source_voltage_upper","sink_voltage_lower","sink_voltage_upper","source_guaranteed_current","sink_worst_current"};
}
json failure(std::string id,std::string reason) {
    json normalized=json::object(); for (auto name:names) normalized[name]=nullptr;
    return {{"schema_version",1},{"request_id",std::move(id)},{"status","invalid"},{"voltage_status","invalid"},{"current_status","invalid"},
            {"reason_codes",json::array({std::move(reason)})},{"normalized",std::move(normalized)}};
}
json evaluate(std::string_view input) {
    auto j=parse(input); std::string id;
    if (j.is_object() && j.contains("request_id") && id_valid(j["request_id"])) id=j["request_id"].get<std::string>();
    try {
        keys(j,{"schema_version","request_id","source","sink","model_state"});
        require(j["schema_version"].is_number_integer() && j["schema_version"]==1 && id_valid(j["request_id"]));
        require(j["model_state"]=="caller-declared-applicable" || j["model_state"]=="incomplete");
        keys(j["source"],{"voltage","guaranteed_current"});
        keys(j["sink"],{"voltage","worst_current"});
        keys(j["source"]["voltage"],{"lower","upper"});
        keys(j["sink"]["voltage"],{"lower","upper"});
        std::array<std::optional<Decimal>,6> q={quantity(j["source"]["voltage"]["lower"],'V'),quantity(j["source"]["voltage"]["upper"],'V'),
            quantity(j["sink"]["voltage"]["lower"],'V'),quantity(j["sink"]["voltage"]["upper"],'V'),
            quantity(j["source"]["guaranteed_current"],'A'),quantity(j["sink"]["worst_current"],'A')};
        if (q[0] && q[1] && q[0]->compare(*q[1])>0) throw Invalid("source_voltage_reversed");
        if (q[2] && q[3] && q[2]->compare(*q[3])>0) throw Invalid("sink_voltage_reversed");
        auto out=failure(id,"compatible_under_declared_model"); out["reason_codes"]=json::array();
        for (std::size_t i=0;i<q.size();++i) if (q[i]) out["normalized"][names[i]]=q[i]->canonical();
        bool below=false,above=false;
        for (std::size_t i=0;i<2;++i) if (q[i]) {
            below=below || (q[2] && q[i]->compare(*q[2])<0);
            above=above || (q[3] && q[i]->compare(*q[3])>0);
        }
        if (below) out["reason_codes"].push_back("source_voltage_below_sink_minimum");
        if (above) out["reason_codes"].push_back("source_voltage_above_sink_maximum");
        bool voltage_missing=false;
        for (std::size_t i=0;i<4;++i) if (!q[i]) { voltage_missing=true; out["reason_codes"].push_back(std::string("missing_")+names[i]); }
        std::string voltage=below || above?"outside":voltage_missing?"indeterminate":"covered";
        bool insufficient=q[4] && q[5] && q[4]->compare(*q[5])<0;
        if (insufficient) out["reason_codes"].push_back("source_current_below_sink_demand");
        if (!q[4]) out["reason_codes"].push_back("missing_source_guaranteed_current");
        if (!q[5]) out["reason_codes"].push_back("missing_sink_worst_current");
        std::string current=insufficient?"outside":!q[4] || !q[5]?"indeterminate":"covered";
        bool incomplete=j["model_state"]=="incomplete";
        if (incomplete) out["reason_codes"].push_back("model_incomplete");
        std::string status=voltage=="outside" || current=="outside"?"incompatible":
            voltage=="indeterminate" || current=="indeterminate" || incomplete?"indeterminate":"compatible-under-declared-model";
        out["status"]=status; out["voltage_status"]=voltage; out["current_status"]=current;
        if (out["reason_codes"].empty()) out["reason_codes"].push_back("compatible_under_declared_model");
        return out;
    } catch (const Invalid& e) { return failure(id,e.what()); }
}
}
