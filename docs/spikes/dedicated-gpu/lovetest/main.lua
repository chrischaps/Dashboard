-- A plain window that draws as fast as it is allowed. Argument: 0 = vsync off, 1 = vsync on.
local t = 0
function love.load(args)
  love.window.setMode(500, 300, { vsync = tonumber(args[1] or '0') })
  love.window.setTitle('spike-234 load')
end
function love.update(dt) t = t + dt end
function love.draw()
  love.graphics.setColor(0.3, 0.6 + 0.4 * math.sin(t), 0.9)
  love.graphics.rectangle('fill', 0, 0, 500, 300)
  love.graphics.setColor(1, 1, 1)
  love.graphics.print(('fps %d  renderer %s'):format(love.timer.getFPS(), select(4, love.graphics.getRendererInfo())), 10, 10)
end
