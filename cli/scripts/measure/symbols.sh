#!/bin/sh
# The socket, connect and resolver symbols each binary imports, for Mach-O, ELF and PE. A pass lists none.
# Statically linked code has no imports to list, so the Linux targets are built against glibc, dynamically.
# usage: symbols.sh <binary>...
pat='(^|[ _])(socket|socketpair|connect|bind|listen|accept|accept4|getaddrinfo|gethostbyname|gethostbyname2|getnameinfo|sendto|sendmsg|recvfrom|recvmsg|res_n?query|res_init|WSAStartup|WSASocketW|WSAConnect|closesocket)(@|$| )|ws2_32|WS2_32'
fails=0
for b in "$@"; do
  kind=$(file -b "$b")
  case "$kind" in
    Mach-O*) imports=$(nm -u "$b") ;;
    ELF*) imports=$(nm -D --undefined-only "$b") ;;
    PE32*) imports=$(objdump -p "$b" | sed -n '/Import Tables/,$p') ;;
    *) echo "SKIP $b: $kind"; continue ;;
  esac
  count=$(printf '%s\n' "$imports" | grep -c .)
  hits=$(printf '%s\n' "$imports" | grep -E "$pat" | tr -s ' \n' ' ')
  if [ -n "$hits" ]; then
    echo "FAIL $b: $hits"
    fails=1
  else
    echo "PASS $b: none of $count imports is a socket, connect or resolver symbol"
  fi
done
exit $fails
