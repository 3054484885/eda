#include "eda/power.hpp"
#include <iostream>
#include <stdexcept>
using json=nlohmann::json;
namespace {
void expect(bool b,const char* label) { if (!b) throw std::runtime_error(label); }
json quantity(std::string v,std::string unit="V") { return {{"value",v},{"unit",unit}}; }
json request() { return {{"schema_version",1},{"request_id","pair01"},{"model_state","caller-declared-applicable"},
    {"source",{{"voltage",{{"lower",quantity("4.5")},{"upper",quantity("5.5")}}},{"guaranteed_current",quantity("2000","mA")}}},
    {"sink",{{"voltage",{{"lower",quantity("4500","mV")},{"upper",quantity("5500000","uV")}}},{"worst_current",quantity("2","A")}}}}; }
json run(const json& r) { return eda::power::evaluate(r.dump()); }
}
int main() { try {
    auto r=request(); auto a=run(r);
    expect(a["status"]=="compatible-under-declared-model","inclusive normalized boundaries");
    expect(a["normalized"]["source_guaranteed_current"]=="2","current SI");
    r["source"]["guaranteed_current"]=nullptr;
    expect(run(r)["status"]=="indeterminate","missing capacity not zero");
    r["source"]["voltage"]["lower"]=quantity("4.499999999999999999999999999999999");
    expect(run(r)["status"]=="incompatible","outside beats current unknown");
    r["model_state"]="incomplete";
    expect(run(r)["status"]=="incompatible","outside beats incomplete model");
    r=request();r["model_state"]="incomplete";
    expect(run(r)["status"]=="indeterminate","model missing blocks compatibility");
    r=request();r["source"]["voltage"]["lower"]=quantity("6");
    expect(run(r)["status"]=="invalid","source reversed invalid beats outside");
    r=request();r["source"]["guaranteed_current"]=quantity("-1e-128","A");
    expect(run(r)["reason_codes"][0]=="negative_dc_value","tiny negative invalid");
    r=request();r["sink"]["worst_current"]=quantity("0","V");
    expect(run(r)["reason_codes"][0]=="dimension_mismatch","zero with wrong dimension invalid");
    bool duplicate=false;
    try { (void)eda::power::evaluate("{\"x\":1,\"\\u0078\":2}"); }
    catch (const eda::power::Invalid& e) { duplicate=std::string(e.what())=="duplicate_key"; }
    expect(duplicate,"duplicate key rejection");
    std::cout<<"PASS power envelope library cases\n";return 0;
} catch (const std::exception& e) { std::cerr<<e.what()<<'\n';return 1; } }
