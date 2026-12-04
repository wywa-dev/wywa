#!/bin/sh
# Usage: sh scripts/run-with-timeout.sh SECONDS COMMAND [ARG ...]
if command -v timeout >/dev/null 2>&1; then
  exec timeout "$@"
fi
if command -v gtimeout >/dev/null 2>&1; then
  exec gtimeout "$@"
fi

exec perl -e '
  use strict;
  use warnings;
  use POSIX qw(setpgid);

  my $seconds = shift;
  my $pid = fork();
  die "error: timeout could not fork: $!\n" unless defined $pid;
  if ($pid == 0) {
    setpgid(0, 0) or die "error: timeout could not create a process group: $!\n";
    exec { $ARGV[0] } @ARGV or exit($!{ENOENT} ? 127 : 126);
  }
  setpgid($pid, $pid);

  my $stop = sub {
    kill "KILL", -$pid;
    waitpid($pid, 0);
    exit shift;
  };
  $SIG{HUP} = sub { $stop->(129) };
  $SIG{INT} = sub { $stop->(130) };
  $SIG{TERM} = sub { $stop->(143) };
  $SIG{ALRM} = sub {
    print STDERR "error: command timed out after ${seconds}s\n";
    $stop->(124);
  };

  alarm $seconds;
  waitpid($pid, 0);
  my $status = $?;
  alarm 0;
  my $signal = $status & 127;
  exit($signal ? 128 + $signal : $status >> 8);
' -- "$@"
