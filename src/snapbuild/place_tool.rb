# encoding: UTF-8
# 秒筑 (SnapBuild) - 自定义黑线框跟鼠定位放置 Tool（左键落位 / Esc 取消）

module SnapBuild
  class PlaceHouseTool
    def initialize(model, schema, wireframe_pts, options, &on_done)
      @model = model
      @context = model.active_entities
      @schema = schema
      @options = options
      @wireframe_pts = wireframe_pts || []
      @on_done       = on_done
      @ip            = Sketchup::InputPoint.new
      @position      = Geom::Point3d.new(0, 0, 0)
      @placed        = false
    end

    def activate
      Sketchup.status_text = '移动鼠标定位，点击左键放置，Esc 取消'
      Sketchup.active_model.active_view.invalidate
    end

    def deactivate(view)
      view.invalidate
      @on_done.call(@placed, @error) if @on_done
    end

    def onMouseMove(_flags, x, y, view)
      update_position(x, y, view)
      view.invalidate
    end

    def update_position(x, y, view)
      @ip.pick(view, x, y)
      if @ip.valid?
        pt = @ip.position
        @position = Geom::Point3d.new(pt.x, pt.y, pt.z)
      else
        ray = view.pickray(x, y)
        hit = Geom.intersect_line_plane(ray, [ORIGIN, Z_AXIS])
        @position = hit if hit
      end
    end

    def onLButtonDown(_flags, x, y, view)
      model = view.model
      raise '当前编辑环境已改变' unless model == @model && model.active_entities == @context
      update_position(x, y, view)
      inst = Builder.transaction(model, '秒筑生成并放置户型') do
        defn = Builder.create_house_definition(model, @schema, @options)
        tr = model.edit_transform.inverse * Geom::Transformation.translation(@position)
        instance = model.active_entities.add_instance(defn, tr)
        raise '无法放置户型组件' unless instance && instance.valid?
        instance
      end
      @placed = true
      model.selection.clear
      model.selection.add(inst)
    rescue StandardError => e
      @error = e.message
    ensure
      model.select_tool(nil) if model && model.valid?
    end

    def onCancel(_reason, _view)
      Sketchup.active_model.select_tool(nil)
    end

    def draw(view)
      return if @wireframe_pts.empty?

      tr = Geom::Transformation.translation(@position)
      transformed = @wireframe_pts.map { |pt| pt.transform(tr) }

      view.drawing_color = Sketchup::Color.new(24, 24, 27)
      view.line_width = 1
      view.draw(GL_LINES, transformed)
      @ip.draw(view) if @ip.display?
    end

    def getExtents
      bb = Geom::BoundingBox.new
      return bb if @wireframe_pts.empty?

      tr = Geom::Transformation.translation(@position)
      @wireframe_pts.each { |pt| bb.add(pt.transform(tr)) }
      bb
    end
  end
end
