# encoding: UTF-8
module SnapBuild
  module BayWindow
    extend self

    # Construction in opening-local coordinates; no transform is applied to the main wall.
    def build(entities, windows, b, mats, tags)
      width = b[:op_w]
      sill = b[:sill]
      height = b[:wh]
      top = sill + height
      depth = b[:bay_depth]
      half = b[:thick] / 2.0
      glazed = b[:glazed]
      x, y, angle = b.values_at(:mx, :my, :angle)
      ux = Math.cos(angle)
      uy = Math.sin(angle)
      nx = -uy * b[:out_sign]
      ny = ux * b[:out_sign]
      label = b[:label]
      structure = entities.add_group
      structure.name = "#{label}_飘窗结构"
      structure.layer = tags[:wall]
      body = structure.entities
      outer_width = glazed ? width : width + 240
      center = half + depth / 2.0
      base_h = glazed ? [120.0, sill - 25].min : sill - 25
      cap_h = [b[:floor_h] - top, glazed ? 120.0 : b[:floor_h]].min
      block = lambda do |name, lateral, z, w, h|
        g = body.add_group
        g.name = name
        Builder.add_oriented_box(g.entities, x + nx*center + ux*lateral, y + ny*center + uy*lateral,
                                 z, w, depth, h, angle, mats[:wall])
        WallSolids.check!(g, "#{label}#{name}")
      end
      block.call('底板', 0, sill-25-base_h, outer_width, base_h)
      block.call('顶板', 0, top, outer_width, cap_h)

      # Extrude one T outline: 25 mm recess and lip, 30 mm ears only at the room face.
      stone = body.add_group
      stone.name = "#{label}_飘窗石材台板"
      a = width/2.0
      profile = [[-a,half+depth],[a,half+depth],[a,-half],[a+30,-half],
                 [a+30,-half-25],[-a-30,-half-25],[-a-30,-half],[-a,-half]]
      polygon = profile.map { |u,v| [x+ux*u+nx*v,y+uy*u+ny*v] }
      Builder.add_slab(stone.entities, polygon, sill-25, sill, mats[:bay_stone])
      WallSolids.check!(stone, "#{label}台板")

      unit = windows.entities.add_group
      unit.name = "#{label}(飘窗)"
      unit.layer = tags[:window]
      frame = lambda do |name, u, v, rotation, len|
        Builder.add_window_assembly(unit.entities, x + ux*u + nx*v, y + uy*u + ny*v, rotation,
                                    len, sill, height, mats, tags[:window], name, 'bay')
      end
      frame.call('正面窗', 0, half+depth-37.5, angle, width)
      [-1,1].each do |dir|
        side = dir.negative? ? '左' : '右'
        if glazed
          frame.call("#{side}侧窗", dir*(a-37.5), half+(depth-75)/2, angle + Math::PI/2, depth-75)
        else
          block.call("#{side}侧封墙", dir*(a+60), sill-25, 120, height+25)
        end
      end
    end

    def glazed_ids(definition, data)
      windows = definition.entities.grep(Sketchup::Group).find { |g| g.name == '窗' }
      return [] unless windows
      glazed = windows.entities.grep(Sketchup::Group).select do |unit|
        unit.name.end_with?('(飘窗)') && unit.entities.grep(Sketchup::Group).any? { |g| g.name == '左侧窗' }
      end.map(&:name)
      data.fetch('openings', []).filter_map { |o| o['id'] if glazed.include?("#{o['label']}(飘窗)") }
    end
  end
end
