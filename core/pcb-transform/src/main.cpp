#include "json.hpp"
#include <array>
#include <iostream>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
using json=nlohmann::json;
using Point=std::array<long long,2>;
static void need(bool b){if(!b)throw std::runtime_error("invalid_request");}
static void keys(const json& j,std::initializer_list<const char*> names){need(j.is_object()&&j.size()==names.size());for(auto n:names)need(j.contains(n));}
static long long integer(const json& j,long long low,long long high){need(j.is_number_integer()&&j>=low&&j<=high);return j.get<long long>();}
static std::string text(const json& j,bool empty=false){need(j.is_string());auto s=j.get<std::string>();need((empty||!s.empty())&&s.size()<=512);return s;}
static Point point(const json& j){need(j.is_array()&&j.size()==2);return {integer(j[0],-1000000000,1000000000),integer(j[1],-1000000000,1000000000)};}
#include "trace-distance.hpp"
// Doubled ticks keep odd diameters exact. A capsule is a segment plus a disk.
static json clearance(const json& r){
 const bool traces=integer(r.at("schema_version"),2,3)==3;
 if(traces)keys(r,{"schema_version","unit","bounds","gap","shapes","lines"});
 else keys(r,{"schema_version","unit","bounds","gap","shapes"});
 need(r.at("unit")=="pcb-mil-1e-4");
 const auto& b=r.at("bounds");need(b.is_array()&&b.size()==4);
 std::array<long long,4> box{};
 for(std::size_t i=0;i<4;i++)box[i]=2*integer(b[i],-1000000000,1000000000);
 need(box[0]<box[2]&&box[1]<box[3]);
 const auto gap=2*integer(r.at("gap"),0,100000000);
 const auto& shapes=r.at("shapes");need(shapes.is_array()&&!shapes.empty()&&shapes.size()<=4096);
 struct Shape{long long x,y,w,h,radius;};std::vector<Shape> prior;
 json outside=json::array(),pairs=json::array(),extents=json::array();std::set<std::string> seen;
 for(const auto& s:shapes){
  keys(s,{"id","center","size","angle","type"});need(seen.insert(text(s.at("id"))).second);
  auto [x,y]=point(s.at("center"));x*=2;y*=2;
  auto [w,h]=point(s.at("size"));need(w>0&&h>0&&w<=100000000&&h<=100000000);
  const auto angle=integer(s.at("angle"),0,270);need(angle%90==0);if(angle%180)std::swap(w,h);
  const auto type=text(s.at("type"));need(type=="RECT"||type=="OVAL"||(type=="ELLIPSE"&&w==h));
  const auto radius=type=="RECT"?0LL:std::min(w,h);
  extents.push_back({x-w,y-h,x+w,y+h});
  if(x-w<box[0]||y-h<box[1]||x+w>box[2]||y+h>box[3])outside.push_back(prior.size());
  for(std::size_t i=0;!traces&&i<prior.size();++i){
   const auto& a=prior[i];const auto rad=radius+a.radius;
   const auto dx=std::max(0LL,std::abs(x-a.x)-(w-radius)-a.w);
   const auto dy=std::max(0LL,std::abs(y-a.y)-(h-radius)-a.h);
   if(dx>rad+gap||dy>rad+gap)continue;
   const auto d=dx*dx+dy*dy;
   if(d<=rad*rad||d<(rad+gap)*(rad+gap)){
    need(pairs.size()<65536);pairs.push_back({i,prior.size(),d<=rad*rad?"contact":"below-gap"});
   }
  }
  prior.push_back({x,y,w-radius,h-radius,radius});
 }
 if(traces){
  const auto& lines=r.at("lines");need(lines.is_array()&&lines.size()<=8192&&lines.size()*prior.size()<=8388608);
  for(std::size_t j=0;j<lines.size();++j){
   const auto& line=lines[j];keys(line,{"id","start","end","width"});need(seen.insert(text(line.at("id"))).second);
   auto a=point(line.at("start")),b2=point(line.at("end"));need(a!=b2);
   const auto width=integer(line.at("width"),1,100000000);
   for(int k=0;k<2;++k){a[k]*=2;b2[k]*=2;need(std::abs(a[k]-b2[k])<=800000000);}
   for(std::size_t i=0;i<prior.size();++i){
    const auto& p=prior[i];const auto rad=p.radius+width;
    const auto distance=[&](long long limit){return compareTrace(a,b2,{p.x,p.y},{p.w,p.h},limit);};
    const bool contact=distance(rad)<=0;
    if(contact||(gap&&distance(rad+gap)<0)){
     need(pairs.size()<65536);pairs.push_back({i,j,contact?"contact":"below-gap"});
    }
   }
  }
  return {{"kind","pcb-trace-clearance"},{"pads",prior.size()},{"lines",lines.size()},{"pairs",pairs}};
 }
 return {{"kind","pcb-pad-clearance"},{"extents_x2",extents},{"outside",outside},{"pairs",pairs}};
}
int main(){
#ifdef _WIN32
 _setmode(_fileno(stdin),_O_BINARY);_setmode(_fileno(stdout),_O_BINARY);
#endif
 try{
  std::string input;char buffer[8192];while(std::cin){std::cin.read(buffer,sizeof(buffer));auto n=static_cast<std::size_t>(std::cin.gcount());need(input.size()+n<=4*1024*1024);input.append(buffer,n);}need(!std::cin.bad());
  struct Frame{bool object;std::set<std::string> names;};std::vector<Frame> frames;
  auto callback=[&](int,json::parse_event_t e,json& v){
   if(e==json::parse_event_t::object_start||e==json::parse_event_t::array_start){need(frames.size()<16);frames.push_back({e==json::parse_event_t::object_start,{}});}
   else if(e==json::parse_event_t::key){need(!frames.empty()&&frames.back().object);need(frames.back().names.insert(v.get<std::string>()).second);}
   else if(e==json::parse_event_t::object_end||e==json::parse_event_t::array_end){need(!frames.empty());frames.pop_back();}return true;
  };
  auto r=json::parse(input,callback);
  if(r.contains("schema_version")&&(r.at("schema_version")==2||r.at("schema_version")==3)){std::cout<<clearance(r).dump()<<'\n';return 0;}
  keys(r,{"schema_version","unit","frame","tolerance","pads","endpoints"});
  need(r["schema_version"].is_number_integer()&&r["schema_version"]==1);
  need(r["unit"]=="pcb-mil-1e-4"&&r["frame"]=="explicit-cartesian");
  const auto tolerance=integer(r["tolerance"],0,10000);
  need(r["pads"].is_array()&&r["pads"].size()<=4096&&r["endpoints"].is_array()&&r["endpoints"].size()<=8192);
  struct Endpoint{std::string id,net;Point p;long long layer;};std::vector<Endpoint> endpoints;std::set<std::string> seen;
  for(const auto& e:r["endpoints"]){keys(e,{"id","net","point","layer"});auto name=text(e["id"]);need(seen.insert(name).second);
   endpoints.push_back({name,text(e["net"],true),point(e["point"]),integer(e["layer"],1,4096)});}
  auto rows=json::array();seen.clear();std::size_t hits=0;
  for(const auto& p:r["pads"]){keys(p,{"id","net","origin","local","rotation","mirror_x","layer"});auto name=text(p["id"]);need(seen.insert(name).second);
   auto origin=point(p["origin"]),local=point(p["local"]);const auto angle=integer(p["rotation"],0,270);need(angle%90==0&&p["mirror_x"].is_boolean());
   if(p["mirror_x"].get<bool>())local[0]=-local[0];
   const auto x=local[0],y=local[1];if(angle==90)local={-y,x};else if(angle==180)local={-x,-y};else if(angle==270)local={y,-x};
   Point world{origin[0]+local[0],origin[1]+local[1]};const auto net=text(p["net"],true);const auto layer=integer(p["layer"],1,4096);
   auto exact=json::array(),near=json::array(),other=json::array();
   for(const auto& e:endpoints){if(e.layer!=layer)continue;const auto dx=e.p[0]-world[0],dy=e.p[1]-world[1];
    if(dx < -tolerance||dx>tolerance||dy < -tolerance||dy>tolerance)continue;
    const auto distance=dx*dx+dy*dy;
    if(distance>tolerance*tolerance)continue;need(++hits<=65536);
    auto hit=json{{"endpoint_id",e.id},{"delta",Point{dx,dy}},{"distance_squared",distance}};
    if(net.empty()||e.net.empty()||net!=e.net){hit["net"]=e.net;other.push_back(hit);}else if(distance==0)exact.push_back(hit);else near.push_back(hit);
   }
   rows.push_back({{"id",name},{"point",world},{"same_net_exact",exact},{"same_net_near",near},{"other_or_unknown_net",other}});
  }
  std::cout<<json{{"schema_version",1},{"kind","pcb-pad-center-transform"},{"unit","pcb-mil-1e-4"},{"frame","explicit-cartesian"},
   {"rows",rows},{"electrical_connectivity","not-verified"},{"pad_shape","not-transformed"}}.dump()<<'\n';return 0;
 }catch(const std::exception&){std::cout<<"{\"schema_version\":1,\"status\":\"invalid\",\"reason\":\"invalid_request\"}\n";return 2;}
}
