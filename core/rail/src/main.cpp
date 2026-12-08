#include "eda/rail.hpp"
#include <iostream>
#include <string>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin),_O_BINARY);_setmode(_fileno(stdout),_O_BINARY);
#endif
    try {
        std::string input;char buffer[8192];
        while (std::cin) {
            std::cin.read(buffer,sizeof(buffer));auto count=static_cast<std::size_t>(std::cin.gcount());
            if (input.size()+count>4*1024*1024) throw eda::rail::Invalid("input_too_large");
            input.append(buffer,count);
        }
        if (std::cin.bad()) throw std::runtime_error("stdin failure");
        auto result=eda::rail::evaluate(input);std::cout<<result.dump()<<'\n';
        return result["status"]=="invalid"?2:0;
    } catch (const eda::rail::Invalid& e) { std::cout<<eda::rail::failure("",e.what()).dump()<<'\n';return 2; }
    catch (const std::exception&) { std::cout<<eda::rail::failure("","internal_error").dump()<<'\n';return 3; }
}
