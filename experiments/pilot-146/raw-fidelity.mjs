// Derived from BrewMate 1f6cd04 src/rawJsonInspection.ts, SHA256 066ef4884cc4744f79dfbe57eca336197027bd8aecd393bb13b2e56bb6650045
export const RAW_JSON_MAX_LENGTH = 50 * 1024 * 1024;
export const RAW_JSON_MAX_DEPTH = 256;
const MAX_NUMBER_TOKEN_LENGTH = 1024;
function canonicalDecimal(token) {
    const match = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token);
    if (!match) throw 'invalid_json';
    const [, sign, whole, fraction = '', exponent = '0'] = match;
    const digits = (whole + fraction).replace(/^0+/, '');
    if (digits.length === 0) return '0';
    const significant = digits.replace(/0+$/, '');
    const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
    return sign + significant + 'e' + scale.toString();
}
function retainsDecimalValue(token) {
    const number = Number(token);
    if (!Number.isFinite(number) || Object.is(number, -0)) return false;
    const serialized = JSON.stringify(number);
    return token === serialized || canonicalDecimal(token) === canonicalDecimal(serialized);
}
export function inspectRawJson(raw) {
    return walkRawJson(raw);
}
export function inspectRawJsonFidelity(raw) {
    return walkRawJson(raw, true);
}
function walkRawJson(raw, checkNumbers = false) {
    if (typeof raw !== 'string') return 'invalid_json';
    if (raw.length > RAW_JSON_MAX_LENGTH) return 'raw_json_limit';
    let pos = 0;
    let duplicate = false;
    let numericLoss = false;
    const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
    const invalid = ()=>{
        throw 'invalid_json';
    };
    function space() {
        while(pos < raw.length){
            const c = raw.charCodeAt(pos);
            if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break;
            pos++;
        }
    }
    function take(expected) {
        space();
        if (raw[pos] !== expected) return false;
        pos++;
        return true;
    }
    function requireChar(expected) {
        if (!take(expected)) invalid();
    }
    function stringToken() {
        if (raw[pos] !== '"') invalid();
        const start = pos++;
        while(pos < raw.length){
            const c = raw.charCodeAt(pos++);
            if (c === 0x22) return raw.slice(start, pos);
            if (c < 0x20) invalid();
            if (c === 0x5c) {
                const escape = raw[pos++];
                if (escape === 'u') {
                    if (!/^[0-9a-fA-F]{4}$/.test(raw.slice(pos, pos + 4))) invalid();
                    pos += 4;
                } else if (escape === undefined || !'"\\/bfnrt'.includes(escape)) {
                    invalid();
                }
            }
        }
        return invalid();
    }
    function value(depth) {
        if (depth > RAW_JSON_MAX_DEPTH) throw 'raw_json_limit';
        space();
        const c = raw[pos];
        if (c === '{') {
            pos++;
            const names = new Set();
            if (take('}')) return;
            do {
                space();
                const name = JSON.parse(stringToken());
                if (names.has(name)) duplicate = true;
                names.add(name);
                requireChar(':');
                value(depth + 1);
            }while (take(','))
            requireChar('}');
            return;
        }
        if (c === '[') {
            pos++;
            if (take(']')) return;
            do {
                value(depth + 1);
            }while (take(','))
            requireChar(']');
            return;
        }
        if (c === '"') {
            stringToken();
            return;
        }
        for (const literal of [
            'true',
            'false',
            'null'
        ]){
            if (raw.startsWith(literal, pos)) {
                pos += literal.length;
                return;
            }
        }
        numberToken.lastIndex = pos;
        if (!numberToken.test(raw)) invalid();
        const end = numberToken.lastIndex;
        if (checkNumbers) {
            if (end - pos > MAX_NUMBER_TOKEN_LENGTH) throw 'raw_json_limit';
            if (!retainsDecimalValue(raw.slice(pos, end))) numericLoss = true;
        }
        pos = end;
    }
    try {
        value(0);
        space();
        if (pos !== raw.length) return 'invalid_json';
        if (duplicate) return 'ambiguous_json';
        return numericLoss ? 'numeric_fidelity' : 'ok';
    } catch (error) {
        return error === 'raw_json_limit' ? 'raw_json_limit' : 'invalid_json';
    }
}
