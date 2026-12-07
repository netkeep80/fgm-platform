#pragma once
#include <fgm/evaluator.hpp>
#include <string_view>

namespace fgmr {
// Resolver for already admitted resource bytes. The transport layer owns
// canonical JSON admission; this boundary checks actual SHA and strict schema.
fgm::VolumeSampler prepare_axis_sector(const fgm::VolumeDescriptor& descriptor,
                                       std::string_view bytes);
}
