export function eraseZoneCells(grid, cells, canErase, emptyCode = "___") {
  let erased = 0;
  for (const { x, y } of cells) {
    if (y < 0 || x < 0 || y >= grid.length || x >= (grid[y]?.length ?? 0)) continue;
    if (!canErase(x, y) || grid[y][x] === emptyCode) continue;
    grid[y][x] = emptyCode;
    erased++;
  }
  return erased;
}

export function eraseConnectedZone(grid, startX, startY, canErase, emptyCode = "___") {
  if (
    startY < 0 || startX < 0 || startY >= grid.length || startX >= (grid[startY]?.length ?? 0)
    || !canErase(startX, startY)
  ) return 0;
  const target = grid[startY][startX];
  if (target === emptyCode) return 0;
  const queue = [{ x: startX, y: startY }];
  const seen = new Set();
  let erased = 0;
  while (queue.length) {
    const { x, y } = queue.pop();
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (y < 0 || x < 0 || y >= grid.length || x >= (grid[y]?.length ?? 0)) continue;
    if (!canErase(x, y) || grid[y][x] !== target) continue;
    grid[y][x] = emptyCode;
    erased++;
    queue.push({ x: x - 1, y }, { x: x + 1, y }, { x, y: y - 1 }, { x, y: y + 1 });
  }
  return erased;
}
