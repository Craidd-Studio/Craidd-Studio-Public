"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const util_js_1 = require("./util.js");
const items = [{ name: "a", qty: 1 }, { name: "b", qty: 2 }];
let sum = 0;
for (const item of items) {
    sum += (0, util_js_1.twice)(item.qty);
}
console.log(sum, util_js_1.loaded);
//# sourceMappingURL=main.js.map