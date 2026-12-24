import { twice, loaded } from "./util.js";
const items = [{ name: "a", qty: 1 }, { name: "b", qty: 2 }];
let sum = 0;
for (const item of items) {
    sum += twice(item.qty);
}
console.log(sum, loaded);
//# sourceMappingURL=main.js.map