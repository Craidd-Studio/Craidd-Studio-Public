#!/usr/bin/env python3
"""Build only the symbol-location fixture that perf-symbol-locations.test.mjs captures.

OUTPUT/build/fixture                   the program to sample
OUTPUT/build/liblocation.so            its stripped library; the hot function has no name in it
OUTPUT/elsewhere/arbitrary-artifact.elf  the matching debug information, renamed and moved away
"""
import argparse
import os
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent


def run(*argv):
    subprocess.run([str(v) for v in argv], check=True, timeout=120, env={**os.environ, 'LC_ALL': 'C'})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('output', type=Path, help='a new folder')
    out = parser.parse_args().output.resolve()
    build, elsewhere = out / 'build', out / 'elsewhere'
    build.mkdir(parents=True)
    elsewhere.mkdir()
    library, debug = build / 'liblocation.so', elsewhere / 'arbitrary-artifact.elf'
    run('g++', '-O2', '-g', '-fPIC', '-shared', '-fno-omit-frame-pointer', '-fno-optimize-sibling-calls',
        '-Wl,--build-id', HERE / 'hot.cpp', '-o', library)
    run('objcopy', '--only-keep-debug', library, debug)
    run('strip', '--strip-unneeded', library)
    # No debug link: only the location declared in Craidd can lead perf to the names.
    run('g++', '-O2', '-g', '-fno-omit-frame-pointer', '-pthread',
        HERE.parent / 'profiling-perf-qualification/many_thread_fixture.cpp', '-ldl', '-o', build / 'fixture')
    print(out)


if __name__ == '__main__':
    main()
