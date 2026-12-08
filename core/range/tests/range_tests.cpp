#include "eda/range.hpp"
#include <iostream>
#include <stdexcept>
#include <string>

using namespace eda::range;
namespace {
int assertions = 0;
void expect(bool b, const char* label) {
    ++assertions;
    if (!b) throw std::runtime_error(label);
}
void equal(const char* a, const char* b) { expect(Decimal::parse(a).compare(Decimal::parse(b)) == 0, "decimal equality"); }
void less(const char* a, const char* b) { expect(Decimal::parse(a).compare(Decimal::parse(b)) < 0, "decimal ordering"); }
void invalid(const std::string& s) {
    bool caught = false;
    try { (void)Decimal::parse(s); } catch (const std::invalid_argument&) { caught = true; }
    expect(caught, "invalid decimal accepted");
}
Quantity q(std::string value, std::string unit = "V") { return {std::move(value), std::move(unit)}; }
}
int main() {
    try {
        equal("0", "-0e128"); equal("0001.00", "1e0"); equal(".5", "5e-1"); equal("+1.", "1");
        equal("1000e-3", "1"); less("-1.0000000000000000000001", "-1"); less("0", "1e-128");
        less("-1e128", "-9e127"); less("9.9999999999999999999999999999999", "10");
        expect(Decimal::parse("-0.000").canonical() == "0", "canonical zero");
        expect(Decimal::parse("+001.2300e-2").canonical() == "0.0123", "canonical normalized");
        expect(Decimal::parse("1e128").canonical().size() == 129, "large canonical");
        expect(Decimal::parse("1e-128").canonical().size() == 130, "tiny canonical");
        for (auto s : {"", "+", ".", "NaN", "Infinity", "1e", "1e129", "1e-129", " 1", "1 ", "1.2.3", "1e2e3", "--1", "0x1"}) invalid(s);
        invalid(std::string(129, '0')); invalid("1e" + std::string(401, '0'));
        Check c{"identity-exact", {q("1"),q("5")}, {q("1000","mV"),q("5000000","uV")}};
        expect(evaluate(c).status == "covered", "inclusive boundaries");
        expect(evaluate(c).normalized.available_upper == "5", "unit normalization");
        c.available.upper = std::nullopt;
        expect(evaluate(c).status == "indeterminate", "missing upper");
        c.requested.lower = q(".9999999999999999999999999999999999");
        expect(evaluate(c).status == "outside", "known lower violation with missing upper");
        c.requested = {q("10"),q("5")};
        expect(evaluate(c).status == "invalid", "reversal outranks missing");
        c.requested = {q("1"),q("5")}; c.available = {q("8"),q("6")};
        expect(evaluate(c).reason_codes[0] == "available_interval_reversed", "available reversal outranks violation");
        c.available = {q("1","mA"),q("5","mA")};
        expect(evaluate(c).reason_codes[0] == "dimension_mismatch", "mismatched dimensions");
        c.available = {q("1","volts"),q("5")};
        expect(evaluate(c).reason_codes[0] == "unsupported_unit", "unknown units");
        c.available = {q("bad","volts"),std::nullopt};
        bool caught = false;
        try { (void)evaluate(c); } catch (const std::invalid_argument&) { caught = true; }
        expect(caught, "invalid decimal not hidden by unknown unit");
        c.requested = {q("-1000","mA"),q("-1","uA")}; c.available = {q("-1","A"),q("0","A")};
        expect(evaluate(c).status == "covered", "negative exact ampere scaling");
        std::cout << "PASS " << assertions << " exact decimal/range assertions\n";
        return 0;
    } catch (const std::exception& e) { std::cerr << "FAIL: " << e.what() << '\n'; return 1; }
}
