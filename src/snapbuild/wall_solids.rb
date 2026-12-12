# encoding: UTF-8
module SnapBuild
  module WallSolids
    extend self
    class InvalidSolid < StandardError; end

    def check!(group, step)
      return group if group && group.valid? && group.manifold? && group.volume > 0

      raise InvalidSolid, "#{step}未形成封闭实体，请检查相邻墙线、墙垛和门窗位置"
    end

    def build(entities, polygons, openings, height, tag, material)
      raise '缺少有效墙线' if polygons.empty?
      sorted = polygons.sort_by do |wp|
        xs, ys = wp.fetch('polygon').transpose
        [[xs.max - xs.min, ys.max - ys.min].max, xs.min, ys.min]
      end
      # A T-junction filler must be present before two walls touch only along an edge.
      # Use a fresh group per attempt; a boolean consumes its operands even on failure.
      orders = [sorted, polygons, sorted.reverse].uniq
      orders.each_with_index do |order, index|
        stage = entities.add_group
        begin
          wall = union_pieces(stage.entities, order, openings, height, material)
          wall.name = '墙体'
          wall.layer = tag
          Builder.clean_coplanar_edges!(wall.entities)
          check!(wall, '清理墙体后')
          raise InvalidSolid, '墙体存在未合并的构件' unless stage.entities.length == 1
        rescue InvalidSolid => e
          stage.erase! if stage.valid?
          raise e if index == orders.size - 1
          next
        end
        result = stage.explode.grep(Sketchup::Group)
        raise InvalidSolid, '合并墙体数量异常' unless result.size == 1
        return check!(result.first, '提取墙体时')
      end
    end

    def union_pieces(entities, order, openings, height, material)
      pieces = order.map do |wp|
        group = entities.add_group
        Builder.add_slab(group.entities, wp.fetch('polygon'), 0.0, height, material)
        check!(group, "墙块 #{wp['id']}")
      end
      openings.each do |op|
        width = op.fetch('width').to_f
        raise InvalidSolid, "#{op['label']}宽度不足 100 mm" if width < 100
        group = entities.add_group
        Builder.add_oriented_box(group.entities, op.fetch('cx'), op.fetch('cy'), 0.0,
                                 width + 8, op.fetch('thickness',240), height, op.fetch('angle',0), material)
        pieces << check!(group, "#{op['label']}补墙")
      end
      merged = pieces.shift
      pieces.each_with_index do |piece, i|
        unless merged.respond_to?(:union)
          raise '当前 SketchUp 不支持实体并集，无法生成完整墙体'
        end
        result = merged.union(piece)
        merged = check!(result, "第 #{i + 1} 次合并")
      end
      merged
    end

    def cut(entities, wall, op, bottom, top, tag, material)
      cutter = entities.add_group
      label = op['label'] || op['id']
      Builder.add_oriented_box(cutter.entities, op.fetch('cx'), op.fetch('cy'), bottom, op.fetch('width'),
                               op.fetch('thickness',240) + 120.0, top - bottom, op.fetch('angle',0), material)
      check!(cutter, "#{label}切割体")
      volume = wall.volume
      result = check!(cutter.subtract(wall), "#{label}开洞")
      raise InvalidSolid, "#{label}未切入墙体" unless result.volume < volume
      result.name = '墙体'
      result.layer = tag
      result
    rescue StandardError => e
      raise InvalidSolid, "#{label}开洞失败，#{e.message}"
    end
  end
end
