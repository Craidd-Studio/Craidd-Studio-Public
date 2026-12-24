export var Kind;
(function (Kind) {
    Kind[Kind["A"] = 0] = "A";
    Kind[Kind["B"] = 1] = "B";
})(Kind || (Kind = {}));
export const loaded = Kind.B;
export function twice(value) {
    const result = value * 2;
    return result;
}
//# sourceMappingURL=util.js.map