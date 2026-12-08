#pragma once
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace eda::range {
// Decimal = sign * digits * 10^scale. The parser bounds all storage/normalization.
class Decimal {
public:
    static Decimal parse(std::string_view text);
    Decimal scaled(int power) const;
    int compare(const Decimal& other) const;
    std::string canonical() const;
    // Input parser budget remains 128 digits; exact intermediate sums may use 1024.
    // Negative operands throw invalid_argument; alignment/carry over budget throws overflow_error.
    Decimal add_nonnegative(const Decimal& other) const;
private:
    bool negative_ = false;
    std::string digits_ = "0";
    int scale_ = 0;
};
struct Quantity { std::string value; std::string unit; };
struct Interval { std::optional<Quantity> lower; std::optional<Quantity> upper; };
struct Check {
    std::string request_id;
    Interval requested;
    Interval available;
};
struct Normalized {
    std::optional<std::string> requested_lower, requested_upper, available_lower, available_upper, unit;
};
struct Result { std::string request_id; std::string status; std::vector<std::string> reason_codes; Normalized normalized; };
// Invalid decimal syntax throws invalid_argument. JSON adapter returns structured invalid.
Result evaluate(const Check& check);
}
