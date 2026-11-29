#include <chrono>
#include <thread>
#include <cstdio>
int main(int c,char**v){ std::thread t([]{for(;;)std::this_thread::sleep_for(std::chrono::milliseconds(50));}); for(int i=0;i<200;i++){ if(i%20==0){printf("tick %d\n",i);fflush(stdout);} std::this_thread::sleep_for(std::chrono::milliseconds(100));} _Exit(0);}
