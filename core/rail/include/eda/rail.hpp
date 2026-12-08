#pragma once
#include "json.hpp"
#include <stdexcept>
#include <string>
#include <string_view>
namespace eda::rail {
struct Invalid : std::runtime_error { using std::runtime_error::runtime_error; };
nlohmann::json evaluate(std::string_view input);
nlohmann::json failure(std::string id,std::string reason);
}
