// Потребитель использует публичный API Core и отдельный резолвер Regenerator, без JSON-заголовков Core.
#include <fgm/evaluator.hpp>
#ifdef FGMP_AXIS_SECTOR_CONSUMER
#include "axis-sector.hpp"
#include "analytic-relief.hpp"
#endif
#include <fstream>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <limits>
#include <locale>
#include <string>
#include <vector>

int main(int argc, char** argv) {
  try {
#ifdef FGMP_AXIS_SECTOR_CONSUMER
    const bool resource=argc==4||argc==5;
    const bool sector=resource&&std::string_view(argv[2])=="--sector";
    const bool relief=resource&&std::string_view(argv[2])=="--relief";
    const bool reverse=argc==3||argc==5;
    if(argc<2||argc>5||(resource&&!sector&&!relief)||
       (reverse&&std::string_view(argv[argc-1])!="--reverse"))
      throw std::runtime_error("E_ARGUMENT");
#else
    constexpr bool sector=false,relief=false;
    const bool reverse=argc==3;
    if(argc<2||argc>3||(reverse&&std::string_view(argv[2])!="--reverse"))
      throw std::runtime_error("E_ARGUMENT");
#endif
    std::ifstream file(argv[1], std::ios::binary);
    if (!file) throw std::runtime_error("E_FIXTURE");
    const std::string bytes(std::istreambuf_iterator<char>{file}, {});
    fgm::VolumeResolver resolve;
#ifdef FGMP_AXIS_SECTOR_CONSUMER
    if(resource){
      std::ifstream input(argv[3],std::ios::binary);
      if(!input)throw fgm::Error(relief?"E_ANALYTIC_RELIEF":"E_SEAT_SECTOR");
      std::string source(std::istreambuf_iterator<char>{input},{});
      resolve=[source=std::move(source),relief](const fgm::VolumeDescriptor& d){
        return relief?fgmr::prepare_analytic_relief(d,source):fgmr::prepare_axis_sector(d,source);
      };
    }
#endif
    const auto model=fgm::Evaluator::from_package(bytes,resolve);
    std::vector<fgm::Point> points;
    for (int z = 0; z < 24; ++z)
      for (int y = 0; y < 16; ++y)
        for (int x = 0; x < 16; ++x)
          points.push_back({double(x) + 0.5, double(y) + 0.5, double(z) + 0.5});
    for (const auto& point : {fgm::Point{0, 0, 0}, fgm::Point{1, 0, 0},
          fgm::Point{1, 1, 0}, fgm::Point{2, 1, 0}, fgm::Point{3, 0, 0}})
      points.push_back(point);
    if(sector)for(int i=0;i<40;++i)for(int j=0;j<40;++j)for(int k=0;k<48;++k)
      points.push_back({2+(i+.37)/2,2+(j+.41)/2,-1+(k+.43)/2});
    if(relief){
      for(int i=0;i<20;++i)for(int j=0;j<20;++j)for(int k=0;k<16;++k)
        points.push_back({6+(i+.37)*.4,6+(j+.41)*.4,6+(k+.43)*.5});
      for(const auto& p:{fgm::Point{12,13,10},fgm::Point{11.95,12.95,10},
        fgm::Point{8,13,10},fgm::Point{12,10,10},fgm::Point{10,10,10},
        fgm::Point{7,10,10},fgm::Point{8.5,10,10},fgm::Point{10,12.5,10},
        fgm::Point{10,10,11.2},fgm::Point{10,13,14},
        fgm::Point{11.98,12.98,10},fgm::Point{11.94,12.94,10},
        fgm::Point{8.02,12.98,10},fgm::Point{10,12.51,13.98},
        fgm::Point{12.745,10,11.19}})
        points.push_back(p);
    }
    std::cout.imbue(std::locale::classic());
    std::cout << std::setprecision(std::numeric_limits<double>::max_digits10);
    for (std::size_t n = 0; n < points.size(); ++n) {
      const auto index = reverse ? points.size() - 1 - n : n;
      const auto sample = model.sample_local(points[index]);
      std::cout << index << '\t' << sample.value << '\t'
        << sample.material.value_or("-") << '\t' << sample.contributor.value_or("-") << '\n';
    }
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
