import { twice, loaded } from "./util.js";
interface Item { name: string; qty: number }
const items: Item[] = [{ name: "a", qty: 1 }, { name: "b", qty: 2 }];
let sum = 0;
for (const item of items) {
  sum += twice(item.qty);
}
console.log(sum, loaded);
