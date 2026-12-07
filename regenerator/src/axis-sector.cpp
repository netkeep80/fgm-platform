#include "axis-sector.hpp"
#include "sha256.hpp"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cmath>
#include <set>
#include <string>

namespace fgmr {
namespace {
using Json=nlohmann::json;
void need(bool valid){if(!valid)throw fgm::Error("E_SEAT_SECTOR");}
double number(const Json& x){
    need(x.is_number());
    const double n=x.get<double>();
    need(std::isfinite(n));return n;
}
fgm::Point vector(const Json& x,bool size){
    need(x.is_array()&&x.size()==3);
    fgm::Point v{};
    for(std::size_t i=0;i<3;++i){
        v[i]=number(x[i]);
        need(size?v[i]>=1.0/1024&&v[i]<=512:std::abs(v[i])<=512);
    }
    return v;
}
}
fgm::VolumeSampler prepare_axis_sector(const fgm::VolumeDescriptor& d,std::string_view bytes){
    need(d.format=="axis_sector_v1"&&!bytes.empty()&&bytes.size()<=65536&&
         !bytes.starts_with("\xEF\xBB\xBF")&&bytes.find('\0')==std::string_view::npos);
    need(sha256(bytes)==d.sha256);
    Json x;
    try{
        std::set<std::string> keys;
        x=Json::parse(bytes.begin(),bytes.end(),[&](int depth,Json::parse_event_t event,const Json& value){
            need(depth<=3);
            if(event==Json::parse_event_t::key)
                need(depth==1&&keys.insert(value.get<std::string>()).second);
            return true;
        });
    }catch(const Json::exception&){throw fgm::Error("E_SEAT_SECTOR");}
    need(x.is_object()&&x.size()==4&&x.contains("center")&&x.contains("half")&&
         x.contains("ratio")&&x.contains("angle"));
    const auto c=vector(x["center"],false),h=vector(x["half"],true);
    const double ratio=number(x["ratio"]),angle=number(x["angle"]);
    need(ratio>0&&ratio<1&&angle>0&&angle<=90);
    const double a=angle*std::acos(-1.0)/180,scale=std::min(h[0],h[1]);
    const double sn=angle==90?1:std::sin(a),cs=angle==90?0:std::cos(a);
    return [c,h,ratio,scale,sn,cs](const fgm::Point& p){
        need(std::ranges::all_of(p,[](double v){return std::isfinite(v);}));
        const double X=(p[0]-c[0])/h[0],Y=(p[1]-c[1])/h[1],rho=std::hypot(X,Y);
        const double result=std::max({scale*(rho-1),scale*(ratio-rho),
            std::abs(p[2]-c[2])-h[2],scale*(sn*X+cs*std::abs(Y))});
        need(std::isfinite(result));return result;
    };
}
}
