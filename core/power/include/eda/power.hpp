#pragma once
#include "json.hpp"
#include <stdexcept>
#include <string>
#include <string_view>
namespace eda::power {
struct Invalid : std::runtime_error { using std::runtime_error::runtime_error; };
// Mathematical two-instance DC envelope check; does not establish applicability.
nlohmann::json evaluate(std::string_view input);
nlohmann::json failure(std::string id, std::string reason);
}
