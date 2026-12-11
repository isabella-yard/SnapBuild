# encoding: UTF-8
# 秒筑 (SnapBuild) - 自定义黑线框跟鼠定位放置 Tool（左键落位 / Esc 取消）

module SnapBuild
  class PlaceHouseTool
    def initialize(definition, wireframe_pts, &on_done)
      @definition    = definition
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
      @on_done.call(@placed) if @on_done
    end

    def onMouseMove(_flags, x, y, view)
      @ip.pick(view, x, y)
      if @ip.valid?
        pt = @ip.position
        @position = Geom::Point3d.new(pt.x, pt.y, pt.z)
      else
        ray = view.pickray(x, y)
        hit = Geom.intersect_line_plane(ray, [ORIGIN, Z_AXIS])
        @position = hit if hit
      end
      view.invalidate
    end

    def onLButtonDown(_flags, _x, _y, view)
      model = view.model
      return unless @definition && @definition.valid?

      model.start_operation('秒筑放置户型', true)
      begin
        tr = Geom::Transformation.translation(@position)
        inst = model.active_entities.add_instance(@definition, tr)
        model.selection.clear
        model.selection.add(inst) if inst && inst.valid?
        @placed = true
      ensure
        model.commit_operation
      end

      Sketchup.active_model.select_tool(nil)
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
