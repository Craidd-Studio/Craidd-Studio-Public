"""Ask the terminal for mouse reports and print, in hex, exactly the bytes that arrive.

  mouse_bytes.py 1000        old-style reports: one byte each for button, column and row
  mouse_bytes.py 1000 1006   the newer style: decimal numbers

Prints "ready COLUMNS", then "got HEX." once the input has been quiet for a moment, or "got nothing."
"""
import os
import select
import sys
import termios
import tty

modes = ";".join(sys.argv[1:])
before = termios.tcgetattr(0)
tty.setraw(0)
try:
    os.write(1, f"\x1b[?{modes}h\r\nready {os.get_terminal_size().columns}\r\n".encode())
    data, wait = b"", 4.0
    while select.select([0], [], [], wait)[0]:
        data += os.read(0, 1024)
        wait = 0.6
    os.write(1, f"\x1b[?{modes}l".encode())
finally:
    termios.tcsetattr(0, termios.TCSANOW, before)
print(f"got {data.hex() or 'nothing'}.")
