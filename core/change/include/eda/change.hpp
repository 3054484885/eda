#pragma once
#include "json.hpp"
#include <stdexcept>
#include <string>
#include <string_view>
namespace eda::change {
struct Invalid : std::runtime_error { using std::runtime_error::runtime_error; };
// Throws Invalid for protocol/validation failures; never reads or writes evidence/EDA.
nlohmann::json evaluate(std::string_view input);
nlohmann::json failure(std::string id, std::string code);
}
