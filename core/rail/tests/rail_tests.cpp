#include "eda/rail.hpp"
#include <iostream>
#include <stdexcept>
using json=nlohmann::json;
namespace {
void expect(bool condition,const char* reason) { if (!condition) throw std::runtime_error(reason); }
json q(std::string value,std::string unit="V") { return {{"value",value},{"unit",unit}}; }
json sink(std::string id,std::string demand) { return {{"instance_id",id},{"voltage",{{"lower",q("4")},{"upper",q("6")}}},{"worst_current",q(demand,"A")}}; }
json request() { return {{"schema_version",1},{"request_id","rail01"},{"model_state","caller-declared-applicable"},
    {"source",{{"instance_id","source01"},{"voltage",{{"lower",q("4.5")},{"upper",q("5.5")}}},{"guaranteed_current",q("1","A")}}},
    {"sinks",json::array({sink("load01","0.8"),sink("load02","0.8")})}}; }
json run(const json& request) { return eda::rail::evaluate(request.dump()); }
}
int main() { try {
    auto r=request();auto out=run(r);
    expect(out["status"]=="incompatible" && out["current_status"]=="outside","total not pairwise budget");
    expect(out["normalized"]["total_demand"]=="1.6","two instances counted");
    r["sinks"][1]["worst_current"]=nullptr;out=run(r);
    expect(out["status"]=="indeterminate" && out["normalized"]["total_demand"].is_null(),"unknown demand not zero");
    expect(out["normalized"]["known_demand_subtotal"]=="0.8","known subtotal separate");
    r["source"]["guaranteed_current"]=q("0.5","A");
    expect(run(r)["status"]=="incompatible","known partial violation survives unknown");
    r=request();r["sinks"][1]["instance_id"]="load01";
    expect(run(r)["reason_codes"][0]=="duplicate_instance_id","duplicate instance rejected");
    r=request();r["sinks"][0]["instance_id"]="source01";
    expect(run(r)["status"]=="invalid","source sink alias rejected");
    r=request();r["sinks"]=json::array();expect(run(r)["status"]=="invalid","no vacuous rail pass");
    std::cout<<"PASS rail total budget and identity cases\n";return 0;
} catch (const std::exception& e) { std::cerr<<e.what()<<'\n';return 1; } }
