import { describe, expect, it } from 'vitest'
import { analyzeJavaSource, buildJavaWandboxPayload } from '../java'

describe('analyzeJavaSource', () => {
  it('detects public class Main', () => {
    const res = analyzeJavaSource(`
      public class Main {
          public static void main(String[] args) {
              System.out.println("ok");
          }
      }
    `)
    expect(res.publicClassName).toBe('Main')
    expect(res.filename).toBe('Main.java')
    expect(res.qualifiedClassName).toBe('Main')
  })

  it('preserves exact casing for lowercase public class main', () => {
    const res = analyzeJavaSource(`public class main { public static void main(String[] args) {} }`)
    expect(res.publicClassName).toBe('main')
    expect(res.filename).toBe('main.java')
  })

  it('detects ArrayExample and HelloWorld with modifiers', () => {
    expect(analyzeJavaSource(`public final class ArrayExample {}`).filename).toBe('ArrayExample.java')
    expect(analyzeJavaSource(`public abstract class HelloWorld {}`).filename).toBe('HelloWorld.java')
  })

  it('ignores comments, strings, text blocks, and nested classes', () => {
    const res = analyzeJavaSource(`
      // public class FakeComment
      /* public class FakeBlock */
      class Helper {
          String s = "public class FakeString";
          String tb = """
              public class FakeTextBlock
              """;
          public class NestedPublic {}
      }
      public class RealClass {
          public static void main(String[] args) {}
      }
    `)
    expect(res.publicClassName).toBe('RealClass')
    expect(res.filename).toBe('RealClass.java')
  })

  it('handles package declarations', () => {
    const res = analyzeJavaSource(`
      package com.example.app;
      import java.util.*;
      public class Main {
          public static void main(String[] args) {}
      }
    `)
    expect(res.packageName).toBe('com.example.app')
    expect(res.filename).toBe('com/example/app/Main.java')
    expect(res.qualifiedClassName).toBe('com.example.app.Main')
  })

  it('returns null filename for package-private classes', () => {
    const res = analyzeJavaSource(`class Main { public static void main(String[] args) {} }`)
    expect(res.publicClassName).toBeNull()
    expect(res.filename).toBeNull()
  })
})

describe('buildJavaWandboxPayload', () => {
  it('wraps public class Main into codes without modifying source', () => {
    const src = `public class Main {\n    public static void main(String[] args) {}\n}`
    const payload = buildJavaWandboxPayload([{ name: 'Main.java', code: src }])
    expect(payload.codes).toEqual([{ file: 'Main.java', code: src }])
    expect(payload.code).toContain('Main.main(args);')
  })

  it('keeps package-private single file directly in code', () => {
    const src = `class Main { public static void main(String[] args) {} }`
    const payload = buildJavaWandboxPayload([{ name: 'Main.java', code: src }])
    expect(payload.codes).toBeUndefined()
    expect(payload.code).toBe(src)
  })
})
