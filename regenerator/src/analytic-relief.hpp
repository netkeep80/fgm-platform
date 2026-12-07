#pragma once
#include <fgm/evaluator.hpp>
#include <string_view>

namespace fgmr {
// A8-B1: разрешение скруглённого объёмного поля. Core не зависит от Regenerator.
// Транспортный слой отвечает за канонический JSON, резолвер — за SHA и схему.
fgm::VolumeSampler prepare_analytic_relief(const fgm::VolumeDescriptor& descriptor,
                                           std::string_view bytes);
}
