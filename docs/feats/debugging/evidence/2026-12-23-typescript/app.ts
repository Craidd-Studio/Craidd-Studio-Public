interface Item { name: string; qty: number }
type Total = { sum: number };

function add(items: Item[]): Total {
  let sum: number = 0;
  for (const item of items as Item[]) {
    sum += item.qty;
  }
  return { sum };
}
console.log("total", add([{ name: "a", qty: 2 }, { name: "b", qty: 3 }]).sum);
