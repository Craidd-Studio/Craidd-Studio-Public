import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import './style.css';

interface Item { name: string; qty: number }

function total(items: Item[], round: number): number {
  let sum: number = 0;
  for (const item of items) {
    sum += item.qty * round;
  }
  return sum;
}

function App() {
  const [message, setMessage] = useState<string>('ready');
  useEffect(() => {
    let round = 0;
    const timer = setInterval(async () => {
      round += 1;
      const sum = total([{ name: 'a', qty: 2 }, { name: 'b', qty: 3 }], round);
      const hello = await invoke<string>('greet');
      setMessage(`${hello} ${sum}`);
    }, 700);
    return () => clearInterval(timer);
  }, []);
  return <main><h1>Hello</h1><p>{message}</p></main>;
}

const root = document.getElementById('root')!;
createRoot(root).render(<StrictMode><App /></StrictMode>);
