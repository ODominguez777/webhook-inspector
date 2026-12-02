const tokenPattern = /"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g;

export function formatJson(text: string): string | null {
    try {
        JSON.parse(text);
    } catch {
        return null;
    }

    const tokens = text.match(tokenPattern) ?? [];
    const output: string[] = [];
    let depth = 0;
    let bytes = 0;
    function newline() {
        bytes += depth * 2 + 1;
        output.push("\n", "  ".repeat(depth));
    }
    for (const [index, token] of tokens.entries()) {
        if (bytes > 2_500_000 || depth > 100) return null;
        bytes += token.length;
        switch (token) {
            case "{":
            case "[":
                output.push(token);
                if (tokens[index + 1] === (token === "{" ? "}" : "]")) break;
                depth++;
                newline();
                break;
            case "}":
            case "]":
                if (tokens[index - 1] !== (token === "}" ? "{" : "[")) {
                    depth--;
                    newline();
                }
                output.push(token);
                break;
            case ",":
                output.push(token);
                newline();
                break;
            case ":":
                output.push(": ");
                break;
            default:
                output.push(token);
        }
    }
    return output.join("");
}
