#!/usr/bin/env python3
"""Compile the complete Android wrapper and run the login policy contract.

No signed-in account, native gateway, signing key or emulator is used.
"""
import argparse, os, pathlib, subprocess
from kotlin_tools import compile_android

ROOT = pathlib.Path(__file__).resolve().parents[1]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--android-jar', required=True, type=pathlib.Path)
    parser.add_argument('--build-tools', required=True, type=pathlib.Path)
    parser.add_argument('--ecj', required=True, type=pathlib.Path)
    args = parser.parse_args()
    platform, tools, ecj = args.android_jar.resolve(), args.build_tools.resolve(), args.ecj.resolve()
    out = ROOT / 'verification/doubao-compile'
    classes, gen = out / 'classes', out / 'gen'
    classes.mkdir(parents=True, exist_ok=True)
    gen.mkdir(parents=True, exist_ok=True)
    src = ROOT / 'android/app/src/main'
    def run(command):
        subprocess.run(list(map(str, command)), check=True, cwd=ROOT)
    run([tools/'aapt2', 'compile', '--dir', src/'res', '-o', out/'res.zip'])
    run([tools/'aapt2', 'link', '-I', platform, '--manifest', src/'AndroidManifest.xml', '--java', gen, '-o', out/'resources.apk', out/'res.zip'])
    sources = list((src/'java').rglob('*.java')) + list(gen.rglob('*.java'))
    runtime = compile_android(platform, classes, list((src/'java').rglob('*.kt')), sources, [tools/'core-lambda-stubs.jar'])
    run(['java', '-jar', ecj, '-1.8', '-proc:none', '-nowarn', '-classpath', os.pathsep.join(map(str, [platform, classes, runtime, tools/'core-lambda-stubs.jar'])), '-d', classes, *sources])
    policy = src/'java/ai/magpie/mobile/DoubaoLoginPolicy.java'
    test = ROOT/'android/tests/DoubaoLoginPolicyTest.java'
    run(['java', '-jar', ecj, '-1.8', '-proc:none', '-d', out/'policy', policy, test])
    run(['java', '-cp', out/'policy', 'ai.magpie.mobile.DoubaoLoginPolicyTest'])
    print('Android resources, all Java/Kotlin sources and login policy passed')

if __name__ == '__main__':
    main()
