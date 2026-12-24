"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loaded = exports.Kind = void 0;
exports.twice = twice;
var Kind;
(function (Kind) {
    Kind[Kind["A"] = 0] = "A";
    Kind[Kind["B"] = 1] = "B";
})(Kind || (exports.Kind = Kind = {}));
exports.loaded = Kind.B;
function twice(value) {
    const result = value * 2;
    return result;
}
//# sourceMappingURL=util.js.map