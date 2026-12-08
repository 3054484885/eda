#include "eda/range.hpp"
#include <algorithm>
#include <array>
#include <cstdint>
#include <stdexcept>

namespace eda::range {
Decimal Decimal::parse(std::string_view s) {
    if (s.empty() || s.size() > 400) throw std::invalid_argument("invalid decimal length");
    Decimal d;
    std::size_t i = 0;
    if (s[i] == '+' || s[i] == '-') { d.negative_ = s[i] == '-'; ++i; }
    std::string digits;
    int fractional = 0;
    bool dot = false;
    bool any = false;
    while (i < s.size() && s[i] != 'e' && s[i] != 'E') {
        char c = s[i++];
        if (c == '.' && !dot) { dot = true; continue; }
        if (c < '0' || c > '9') throw std::invalid_argument("invalid decimal syntax");
        any = true;
        digits.push_back(c);
        if (dot) ++fractional;
        if (digits.size() > 128) throw std::invalid_argument("decimal coefficient exceeds 128 digits");
    }
    if (!any) throw std::invalid_argument("decimal requires a digit");
    int exponent = 0;
    if (i < s.size()) {
        ++i;
        bool negexp = false;
        if (i < s.size() && (s[i] == '+' || s[i] == '-')) { negexp = s[i] == '-'; ++i; }
        auto start = i;
        for (; i < s.size(); ++i) {
            if (s[i] < '0' || s[i] > '9') throw std::invalid_argument("invalid exponent");
            exponent = exponent * 10 + (s[i] - '0');
            if (exponent > 128) throw std::invalid_argument("exponent outside [-128,128]");
        }
        if (i == start) throw std::invalid_argument("exponent requires a digit");
        if (negexp) exponent = -exponent;
    }
    auto first = digits.find_first_not_of('0');
    if (first == std::string::npos) return Decimal{};
    digits.erase(0, first);
    int scale = exponent - fractional;
    while (digits.size() > 1 && digits.back() == '0') { digits.pop_back(); ++scale; }
    d.digits_ = std::move(digits);
    d.scale_ = scale;
    return d;
}
Decimal Decimal::scaled(int power) const {
    if (power < -6 || power > 6) throw std::invalid_argument("unsupported scale");
    Decimal result = *this;
    result.scale_ += power;
    return result;
}
Decimal Decimal::add_nonnegative(const Decimal& other) const {
    if (negative_ || other.negative_) throw std::invalid_argument("nonnegative addition requires nonnegative operands");
    constexpr std::int64_t limit = 1024;
    if (digits_ == "0") return other;
    if (other.digits_ == "0") return *this;
    const int common_scale = std::min(scale_, other.scale_);
    const auto left_width = static_cast<std::int64_t>(digits_.size()) + static_cast<std::int64_t>(scale_) - common_scale;
    const auto right_width = static_cast<std::int64_t>(other.digits_.size()) + static_cast<std::int64_t>(other.scale_) - common_scale;
    const auto width = std::max(left_width, right_width);
    // Check before allocating aligned strings. Legal rail inputs fit within ~521
    // digits (128 coefficient, exponent +/-128, uA scale, <=256 addends).
    if (width > limit) throw std::overflow_error("decimal addition exceeds 1024 aligned digits");
    auto aligned = [&](const Decimal& d) {
        std::string value = d.digits_;
        value.append(static_cast<std::size_t>(static_cast<std::int64_t>(d.scale_) - common_scale), '0');
        value.insert(0, static_cast<std::size_t>(width) - value.size(), '0');
        return value;
    };
    auto left = aligned(*this), right = aligned(other);
    std::string sum(static_cast<std::size_t>(width), '0');
    int carry = 0;
    for (std::size_t i = sum.size(); i > 0; --i) {
        int digit = (left[i - 1] - '0') + (right[i - 1] - '0') + carry;
        sum[i - 1] = static_cast<char>('0' + digit % 10);
        carry = digit / 10;
    }
    if (carry) {
        if (width == limit) throw std::overflow_error("decimal carry exceeds 1024 digits");
        sum.insert(sum.begin(), '1');
    }
    Decimal result;
    result.scale_ = common_scale;
    while (sum.size() > 1 && sum.back() == '0') { sum.pop_back(); ++result.scale_; }
    result.digits_ = std::move(sum);
    return result;
}
std::string Decimal::canonical() const {
    if (digits_ == "0") return "0";
    std::string out = negative_ ? "-" : "";
    int point = static_cast<int>(digits_.size()) + scale_;
    if (point <= 0) return out + "0." + std::string(static_cast<std::size_t>(-point), '0') + digits_;
    if (point >= static_cast<int>(digits_.size())) return out + digits_ + std::string(static_cast<std::size_t>(point) - digits_.size(), '0');
    return out + digits_.substr(0, static_cast<std::size_t>(point)) + "." + digits_.substr(static_cast<std::size_t>(point));
}
int Decimal::compare(const Decimal& b) const {
    const bool az = digits_ == "0", bz = b.digits_ == "0";
    if (az && bz) return 0;
    if (negative_ != b.negative_) return negative_ ? -1 : 1;
    int mag = 0;
    if (az || bz) mag = az ? -1 : 1;
    else {
        int alen = static_cast<int>(digits_.size()) + scale_;
        int blen = static_cast<int>(b.digits_.size()) + b.scale_;
        if (alen != blen) mag = alen < blen ? -1 : 1;
        else {
            auto count = std::max(digits_.size(), b.digits_.size());
            for (std::size_t i = 0; i < count; ++i) {
                char a = i < digits_.size() ? digits_[i] : '0';
                char other = i < b.digits_.size() ? b.digits_[i] : '0';
                if (a != other) { mag = a < other ? -1 : 1; break; }
            }
        }
    }
    return negative_ ? -mag : mag;
}
namespace {
struct Unit { std::string_view name; int dimension; int power; };
constexpr std::array units = {
    Unit{"V",0,0}, Unit{"mV",0,-3}, Unit{"uV",0,-6},
    Unit{"A",1,0}, Unit{"mA",1,-3}, Unit{"uA",1,-6}};
struct Bound { Decimal value; int dimension; };
std::optional<Bound> convert(const std::optional<Quantity>& q, bool& unknown_unit) {
    if (!q) return {};
    auto value = Decimal::parse(q->value);
    for (const auto& u : units) if (q->unit == u.name) return Bound{value.scaled(u.power), u.dimension};
    unknown_unit = true;
    return {};
}
}
Result evaluate(const Check& c) {
    bool unknown_unit = false;
    // Parse every supplied quantity before evidence-state short circuit.
    auto rmin = convert(c.requested.lower, unknown_unit);
    auto rmax = convert(c.requested.upper, unknown_unit);
    auto amin = convert(c.available.lower, unknown_unit);
    auto amax = convert(c.available.upper, unknown_unit);
    auto result = [&](std::string state, std::string reason) { return Result{c.request_id, std::move(state), {std::move(reason)}, {}}; };
    if (unknown_unit) return result("invalid", "unsupported_unit");
    std::optional<int> dimension;
    for (auto* b : {&rmin, &rmax, &amin, &amax}) if (*b) {
        if (dimension && *dimension != (*b)->dimension) return result("invalid", "dimension_mismatch");
        dimension = (*b)->dimension;
    }
    if (!rmin || !rmax) return result("invalid", "invalid_request");
    Normalized normalized{rmin->value.canonical(), rmax->value.canonical(),
        amin ? std::optional<std::string>(amin->value.canonical()) : std::nullopt,
        amax ? std::optional<std::string>(amax->value.canonical()) : std::nullopt,
        *dimension == 0 ? "V" : "A"};
    auto final = [&](std::string status, std::vector<std::string> reasons) { return Result{c.request_id, std::move(status), std::move(reasons), normalized}; };
    if (rmin->value.compare(rmax->value) > 0) return final("invalid", {"requested_interval_reversed"});
    if (amin && amax && amin->value.compare(amax->value) > 0) return final("invalid", {"available_interval_reversed"});
    std::vector<std::string> reasons;
    if (amin && rmin->value.compare(amin->value) < 0) reasons.push_back("below_available_lower");
    if (amax && rmax->value.compare(amax->value) > 0) reasons.push_back("above_available_upper");
    if (!reasons.empty()) return final("outside", std::move(reasons));
    if (!amin) reasons.push_back("missing_available_lower");
    if (!amax) reasons.push_back("missing_available_upper");
    if (!reasons.empty()) return final("indeterminate", std::move(reasons));
    return final("covered", {"covered"});
}
}
