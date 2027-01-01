"""The last screen a terminal recording draws, row by row."""

import re

_SCREEN_TOKEN = re.compile(r"\x1b\[([0-?]*)[ -/]*([@-~])|\x1b.|([\s\S])")


def _cursor_position(args):
    numbers = [int(n) if n.isdigit() else 0 for n in args.split(";")] if args else [0]
    col = max(numbers[1], 1) if len(numbers) > 1 else 1
    return max(numbers[0], 1) - 1, col - 1


def _line_break(char, row, col, height):
    if char == "\r":
        return row, 0
    return min(height - 1, row + 1), col


def _put(grid, row, col, char, width, height):
    if row < height and col < width:
        grid[row][col] = char
    return col + 1


def screen_lines(raw, width=140, height=40):
    """The last screen the recording draws, row by row, to assert what is visible."""
    grid = [[" "] * width for _ in range(height)]
    row = col = 0
    for match in _SCREEN_TOKEN.finditer(raw.decode("utf-8", errors="replace")):
        args, final, char = match.groups()
        if final:
            if final == "H":
                row, col = _cursor_position(args)
            continue
        if char in ("\r", "\n"):
            row, col = _line_break(char, row, col, height)
        elif char and char >= " ":
            col = _put(grid, row, col, char, width, height)
    return ["".join(line).rstrip() for line in grid]
