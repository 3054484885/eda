#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string>
#include <vector>
#include <iostream>
#include <sstream>

static std::wstring quote_arg(const std::wstring& value) {
  std::wstring out = L"\"";
  unsigned slashes = 0;
  for (wchar_t ch : value) {
    if (ch == L'\\') { ++slashes; continue; }
    if (ch == L'\"') { out.append(slashes * 2 + 1, L'\\'); out += ch; slashes = 0; continue; }
    out.append(slashes, L'\\'); slashes = 0; out += ch;
  }
  out.append(slashes * 2, L'\\'); out += L'\"';
  return out;
}

static void fail(const char* stage, DWORD code) {
  std::cout << "{\"schema_version\":1,\"kind\":\"e5-job-runner\",\"state\":\"blocked\",\"stage\":\"" << stage
            << "\",\"win32_error\":" << code << ",\"engineering_verified\":false}\n";
}

static bool validJobName(const std::wstring& name) {
    if (name.size() != 43 || name.compare(0, 7, L"EDA-E5-") != 0) return false;
    for (size_t i = 0; i < 36; ++i) {
        const wchar_t ch = name[i + 7];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (ch != L'-') return false;
        } else if (!(ch >= L'0' && ch <= L'9') && !(ch >= L'a' && ch <= L'f')) return false;
    }
    return name[21] == L'4' && std::wstring(L"89ab").find(name[26]) != std::wstring::npos;
}

int wmain(int argc, wchar_t** argv) {
    if (argc > 1) {
        const std::wstring mode(argv[1]);
        if (mode == L"--inspect-job" && (argc != 3 || !validJobName(argv[2]))) return 2;
        if (mode == L"--owned-job" && (argc < 5 || !validJobName(argv[2]) ||
            std::wstring(argv[3]) != L"--" || !argv[4][0])) return 2;
    }
  if (argc == 3 && std::wstring(argv[1]) == L"--inspect-process") {
    wchar_t* end = nullptr;
    unsigned long target_pid = std::wcstoul(argv[2], &end, 10);
    if (!end || *end || target_pid == 0 || target_pid > MAXDWORD) { fail("inspect-arguments", ERROR_INVALID_PARAMETER); return 20; }
    HANDLE target = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(target_pid));
    if (!target) { fail("inspect-open-process", GetLastError()); return 21; }
    FILETIME created{}, exited{}, kernel{}, user{};
    if (!GetProcessTimes(target, &created, &exited, &kernel, &user)) {
      DWORD error = GetLastError(); CloseHandle(target); fail("inspect-process-times", error); return 22;
    }
    CloseHandle(target);
    ULARGE_INTEGER identity{}; identity.LowPart = created.dwLowDateTime; identity.HighPart = created.dwHighDateTime;
    std::cout << "{\"schema_version\":1,\"kind\":\"e5-job-process-inspection\",\"state\":\"candidate\",\"inspector_pid\":"
              << GetCurrentProcessId() << ",\"target_pid\":" << target_pid << ",\"target_creation_filetime\":\""
              << identity.QuadPart << "\",\"engineering_verified\":false}\n" << std::flush;
    return 0;
  }
  if (argc == 3 && std::wstring(argv[1]) == L"--inspect-job") {
    const std::wstring job_name = argv[2];
    HANDLE job = OpenJobObjectW(JOB_OBJECT_QUERY, FALSE, job_name.c_str());
    if (!job) { fail("inspect-open-job", GetLastError()); return 23; }
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting{};
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), nullptr)) {
      DWORD error = GetLastError(); CloseHandle(job); fail("inspect-query-job", error); return 24;
    }
    CloseHandle(job);
    std::cout << "{\"schema_version\":1,\"kind\":\"e5-job-object-inspection\",\"state\":\"candidate\",\"inspector_pid\":"
              << GetCurrentProcessId() << ",\"job_name\":\"";
    for (wchar_t ch : job_name) std::cout << static_cast<char>(ch);
    std::cout << "\",\"active_process_count\":" << accounting.ActiveProcesses
              << ",\"engineering_verified\":false}\n" << std::flush;
    return 0;
  }
  if (argc < 2) { fail("arguments", ERROR_INVALID_PARAMETER); return 2; }
  FILETIME runner_created{}, runner_exited{}, runner_kernel{}, runner_user{};
  if (!GetProcessTimes(GetCurrentProcess(), &runner_created, &runner_exited, &runner_kernel, &runner_user)) {
    fail("runner-identity", GetLastError()); return 2;
  }
  std::wstring job_name;
  if (argc >= 4 && std::wstring(argv[1]) == L"--owned-job" && std::wstring(argv[3]) == L"--") job_name = argv[2];
  const int command_start = job_name.empty() ? 1 : 4;
  SetLastError(ERROR_SUCCESS);
  HANDLE job = CreateJobObjectW(nullptr, job_name.empty() ? nullptr : job_name.c_str());
  if (!job) { fail("create-job", GetLastError()); return 3; }
  if (!job_name.empty() && GetLastError() == ERROR_ALREADY_EXISTS) { CloseHandle(job); fail("job-name-reused", ERROR_ALREADY_EXISTS); return 13; }

  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  // Explicitly prohibit both ordinary and silent breakaway by leaving both
  // JOB_OBJECT_LIMIT_BREAKAWAY_OK and JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK clear.
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    DWORD error = GetLastError(); CloseHandle(job); fail("configure-job", error); return 4;
  }

  std::wstring command;
  for (int i = command_start; i < argc; ++i) { if (!command.empty()) command += L' '; command += quote_arg(argv[i]); }
  std::vector<wchar_t> mutable_command(command.begin(), command.end()); mutable_command.push_back(L'\0');
  STARTUPINFOW startup{}; startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(nullptr, mutable_command.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                      nullptr, nullptr, &startup, &process)) {
    DWORD error = GetLastError(); CloseHandle(job); fail("create-process-suspended", error); return 5;
  }
  FILETIME created{}, exited{}, kernel{}, user{};
  if (!GetProcessTimes(process.hProcess, &created, &exited, &kernel, &user) || !AssignProcessToJobObject(job, process.hProcess)) {
    DWORD error = GetLastError(); TerminateProcess(process.hProcess, 126); WaitForSingleObject(process.hProcess, 5000);
    CloseHandle(process.hThread); CloseHandle(process.hProcess); CloseHandle(job); fail("assign-before-resume", error); return 6;
  }
  if (ResumeThread(process.hThread) == static_cast<DWORD>(-1)) {
    DWORD error = GetLastError(); TerminateProcess(process.hProcess, 126); WaitForSingleObject(process.hProcess, 5000);
    CloseHandle(process.hThread); CloseHandle(process.hProcess); CloseHandle(job); fail("resume", error); return 7;
  }
  CloseHandle(process.hThread);
  DWORD wait = WaitForSingleObject(process.hProcess, 180000);
  if (wait != WAIT_OBJECT_0) {
    DWORD error = wait == WAIT_TIMEOUT ? WAIT_TIMEOUT : GetLastError(); TerminateJobObject(job, 124);
    WaitForSingleObject(process.hProcess, 10000); CloseHandle(process.hProcess); CloseHandle(job); fail("writer-wait", error); return 8;
  }
  DWORD exit_code = 0;
  if (!GetExitCodeProcess(process.hProcess, &exit_code)) {
    DWORD error = GetLastError(); CloseHandle(process.hProcess); CloseHandle(job); fail("exit-code", error); return 9;
  }
  CloseHandle(process.hProcess);

  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting{};
  bool complete = false;
  ULONGLONG deadline = GetTickCount64() + 10000;
  do {
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), nullptr)) {
      DWORD error = GetLastError(); CloseHandle(job); fail("query-job", error); return 10;
    }
    if (accounting.ActiveProcesses == 0) { complete = true; break; }
    Sleep(20);
  } while (GetTickCount64() < deadline);

  if (!complete) { CloseHandle(job); fail("job-not-empty", ERROR_TIMEOUT); return 11; }
  ULARGE_INTEGER identity{}; identity.LowPart = created.dwLowDateTime; identity.HighPart = created.dwHighDateTime;
  ULARGE_INTEGER runner_identity{}; runner_identity.LowPart = runner_created.dwLowDateTime; runner_identity.HighPart = runner_created.dwHighDateTime;
  std::cout << "{\"schema_version\":1,\"kind\":\"e5-job-runner\",\"state\":\"candidate\",\"runner_pid\":" << GetCurrentProcessId()
            << ",\"runner_creation_filetime\":\"" << runner_identity.QuadPart << "\",\"root_pid\":" << process.dwProcessId
            << ",\"root_creation_filetime\":\"" << identity.QuadPart << "\",\"job_limit_flags\":" << limits.BasicLimitInformation.LimitFlags
            << ",\"breakaway_ok_flag_set\":false,\"silent_breakaway_ok_flag_set\":false,\"assignment_complete\":true"
            << ",\"query_complete\":true,\"active_process_count\":0,\"exit_code\":" << exit_code
            << ",\"collector_build_id\":\"e5-job-runner-v1\",\"job_name\":\"";
  for (wchar_t ch : job_name) std::cout << static_cast<char>(ch);
  std::cout << "\",\"engineering_verified\":false}\n" << std::flush;
  std::string acknowledgement;
  if (!std::getline(std::cin, acknowledgement) || acknowledgement != "ACK") {
    CloseHandle(job); fail("parent-identity-acknowledgement", ERROR_INVALID_DATA); return 12;
  }
  CloseHandle(job);
  return 0;
}
