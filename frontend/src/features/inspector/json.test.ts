import { describe, expect, it } from "vitest";
import { formatJson } from "./json";

describe("JSON preview", () => {
    it("preserves duplicate keys, large numbers, string escapes, and exponent notation", () => {
        expect(
            formatJson(
                '{"n":90071992547409931,"n":-1e+2,"s":"\\u00ff","a":[{},[]]}',
            ),
        ).toBe(
            '{\n  "n": 90071992547409931,\n  "n": -1e+2,\n  "s": "\\u00ff",\n  "a": [\n    {},\n    []\n  ]\n}',
        );
    });
    it("rejects invalid JSON and handles primitive values", () => {
        expect(formatJson("hello")).toBeNull();
        expect(formatJson(' "hello" ')).toBe('"hello"');
        expect(formatJson("null")).toBe("null");
    });
});
