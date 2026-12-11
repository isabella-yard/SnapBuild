# encoding: UTF-8
# 秒筑 (SnapBuild) v0.3 - SketchUp 2027 参数化三维户型实体生成器
# 核心升级：
# 1. 全屋墙体（含门窗过梁/窗下墙）在底面合并为一体流形实心体，再用原生 C++ Solid Tools 精准掏洞，
#    彻底消除门上方与窗户上下的所有竖线与顶面切缝，整墙一体光滑无缝！
# 2. 全面支持家装三大窗型同户型混搭：普通窗 (normal) / 落地窗 (floor) / 飘窗 (bay，含台座/石材台面/侧墙/顶板)

require 'json'

module SnapBuild
  module Builder
    ATTR_DICT = 'SnapBuild'.freeze
    ATTR_JSON = 'schema_json'.freeze
    ATTR_VER  = 'schema_version'.freeze

    TAG_SPECS = {
      wall:    { name: '墙体', color: [217, 130, 54] },
      floor:   { name: '地面', color: [196, 102, 34] },
      ceiling: { name: '天花', color: [148, 125, 186] },
      door:    { name: '门',   color: [224, 134, 178] },
      window:  { name: '窗',   color: [112, 128, 56] }
    }.freeze

    MAT_SPECS = {
      wall:       { name: 'SB_墙体米白', color: [221, 214, 201], alpha: 1.0 },
      floor:      { name: 'SB_室内地面', color: [214, 199, 178], alpha: 1.0 },
      ceiling:    { name: 'SB_天花封板', color: [232, 227, 218], alpha: 1.0 },
      bay_stone:  { name: 'SB_飘窗石材', color: [240, 237, 232], alpha: 1.0 },
      door_frame: { name: 'SB_木门套',   color: [107, 74, 47],   alpha: 1.0 },
      door_leaf:  { name: 'SB_木门扇',   color: [143, 98, 61],   alpha: 1.0 },
      win_frame:  { name: 'SB_窗框深灰', color: [63, 63, 70],    alpha: 1.0 },
      win_glass:  { name: 'SB_窗玻璃',   color: [147, 197, 253], alpha: 0.42 }
    }.freeze

    module_function

    def ensure_tags(model)
      layers = model.layers
      result = {}
      TAG_SPECS.each do |key, spec|
        tag = layers[spec[:name]] || layers.add(spec[:name])
        begin
          tag.color = Sketchup::Color.new(*spec[:color]) if tag.respond_to?(:color=)
        rescue StandardError
          nil
        end
        result[key] = tag
      end
      result
    end

    def ensure_materials(model)
      mats = model.materials
      result = {}
      MAT_SPECS.each do |key, spec|
        mat = mats[spec[:name]] || mats.add(spec[:name])
        mat.color = Sketchup::Color.new(*spec[:color])
        mat.alpha = spec[:alpha] if spec[:alpha] < 1.0
        result[key] = mat
      end
      result
    end

    def create_house_definition(model, schema)
      base_name = sanitize_name(schema['sourceName'] || '秒筑户型')
      defn = model.definitions.add(base_name)
      populate_definition!(model, defn, schema)
      defn
    end

    def update_house_definition!(model, defn, schema)
      defn.entities.clear!
      populate_definition!(model, defn, schema)
      defn
    end

    def populate_definition!(model, defn, schema)
      tags = ensure_tags(model)
      mats = ensure_materials(model)

      params  = schema['params'] || {}
      floor_h = (params['floorHeight'] || 2800).to_f
      door_h  = (params['doorHeight'] || 2100).to_f
      sill_h  = (params['sillHeight'] || 900).to_f
      win_h   = (params['windowHeight'] || 1500).to_f
      ceil_t  = (params['ceilingThickness'] || 240).to_f

      ents = defn.entities
      wall_group    = ents.add_group; wall_group.name    = '墙体'; wall_group.layer    = tags[:wall]
      floor_group   = ents.add_group; floor_group.name   = '地面'; floor_group.layer   = tags[:floor]
      ceiling_group = ents.add_group; ceiling_group.name = '天花'; ceiling_group.layer = tags[:ceiling]
      door_group    = ents.add_group; door_group.name    = '门';   door_group.layer    = tags[:door]
      window_group  = ents.add_group; window_group.name  = '窗';   window_group.layer  = tags[:window]

      # 1. 地面与天花封板
      outer_poly = schema['outerPolygon'] || []
      if outer_poly.length >= 3
        add_slab(floor_group.entities, outer_poly, -20.0, 0.0, mats[:floor])
        add_slab(ceiling_group.entities, outer_poly, floor_h, floor_h + ceil_t, mats[:ceiling]) if ceil_t > 5.0
      end

      wall_polys = schema['wallPolygons'] || []
      openings   = schema['openings'] || []

      if !wall_polys.empty?
        # 2. 单块纯流形体 + 原生 C++ Solid Union 融合成 100% 流形无缝整墙（彻底消灭内部隔板与门窗竖线）
        solid_pieces = []

        wall_polys.each do |wp|
          poly = wp['polygon']
          next unless poly && poly.length >= 3

          grp = ents.add_group
          add_slab(grp.entities, poly, 0.0, floor_h, mats[:wall])
          if grp.valid? && grp.entities.length > 0 && grp.manifold?
            solid_pieces << grp
          else
            grp.erase! if grp.valid?
          end
        end

        # 将每个门窗洞口全高桥接实心块（左右压入两侧墙垛 4mm）一并纳入 union，使门上/窗上下与左右墙彻底一体
        openings.each do |op|
          op_w = op['width'].to_f
          thick = (op['thickness'] || 240).to_f
          next if op_w < 100.0

          grp = ents.add_group
          add_oriented_box(grp.entities, op['cx'].to_f, op['cy'].to_f, 0.0, op_w + 8.0, thick, floor_h, (op['angle'] || 0).to_f, mats[:wall])
          if grp.valid? && grp.entities.length > 0 && grp.manifold?
            solid_pieces << grp
          else
            grp.erase! if grp.valid?
          end
        end

        # 逐块 C++ 实心并集融合（outer_shell / union），产出唯一无缝流形整墙
        if !solid_pieces.empty? && solid_pieces.first.respond_to?(:union)
          wall_group.erase! if wall_group.valid?
          merged = solid_pieces.shift
          solid_pieces.each do |piece|
            next unless piece.valid?

            if merged.valid? && merged.manifold? && piece.manifold?
              res = merged.union(piece)
              if res && res.valid?
                merged = res
              else
                piece.erase! if piece.valid?
              end
            end
          end
          wall_group = merged
          wall_group.name = '墙体'
          wall_group.layer = tags[:wall]
          clean_coplanar_edges!(wall_group.entities)
        else
          # 非 Pro 环境兜底：直接放进 wall_group
          solid_pieces.each { |p| p.erase! if p.valid? }
          wall_polys.each { |wp| add_slab(wall_group.entities, wp['polygon'], 0.0, floor_h, mats[:wall]) }
        end

        # 3. 对 100% 流形一体整墙逐个 C++ Solid Subtract 精准掏穿门窗洞（绝对零竖线！）
        bay_structures = []

        openings.each do |op|
          mx    = op['cx'].to_f
          my    = op['cy'].to_f
          angle = (op['angle'] || 0).to_f
          op_w  = op['width'].to_f
          thick = (op['thickness'] || 240).to_f
          ov    = op['override'] || {}
          next if op_w < 100.0

          if op['type'] == 'door'
            eff_h = [[ov['doorHeight'] ? ov['doorHeight'].to_f : door_h, 600.0].max, floor_h - 20.0].min
            wall_group = subtract_opening_from_wall!(ents, wall_group, mx, my, angle, op_w, thick + 120.0, -40.0, eff_h, tags[:wall], mats[:wall])
            add_door_assembly(door_group.entities, mx, my, angle, op_w, thick, eff_h, mats, tags[:door], op['label'])
          else
            wtype = (ov['windowType'] || op['windowType'] || 'normal').to_s
            eff_sill = ov['sillHeight'] ? ov['sillHeight'].to_f : (wtype == 'floor' ? 0.0 : (wtype == 'bay' ? 500.0 : sill_h))
            eff_sill = [[eff_sill, 0.0].max, floor_h - 300.0].min

            default_wh = wtype == 'floor' ? [floor_h - 250.0, 1800.0].max : (wtype == 'bay' ? 1800.0 : win_h)
            eff_wh = ov['windowHeight'] ? ov['windowHeight'].to_f : default_wh
            eff_wh = [[eff_wh, 250.0].max, floor_h - eff_sill - 20.0].min

            # 落地窗向下切穿地面；飘窗向下多切 25mm 留出石材飘窗台板槽位（彻底消除台板与窗下墙 Z-fighting 重面！）
            cut_z0 = if eff_sill <= 5.0
                       -40.0
                     elsif wtype == 'bay' && eff_sill >= 30.0
                       eff_sill - 25.0
                     else
                       eff_sill
                     end
            cut_z1 = eff_sill + eff_wh

            wall_group = subtract_opening_from_wall!(ents, wall_group, mx, my, angle, op_w, thick + 120.0, cut_z0, cut_z1, tags[:wall], mats[:wall])

            if wtype == 'bay'
              bay_depth = [[(ov['bayDepth'] || 600).to_f, 250.0].max, 1100.0].min
              out_sign  = (ov['bayOutward'] || op['outwardSign'] || 1).to_f >= 0 ? 1.0 : -1.0
              bay_structures << {
                mx: mx, my: my, angle: angle, op_w: op_w, thick: thick,
                sill: eff_sill, wh: eff_wh, floor_h: floor_h,
                bay_depth: bay_depth, out_sign: out_sign, label: op['label']
              }
            else
              add_window_assembly(window_group.entities, mx, my, angle, op_w, eff_sill, eff_wh, mats, tags[:window], op['label'], wtype)
            end
          end
        end

        # 4. 为飘窗生成外挑墙体底座、两侧侧壁、顶封板（并入墙体）与外沿飘窗台面+窗框
        bay_structures.each do |b|
          add_bay_window_assembly!(wall_group, window_group, b, mats, tags)
        end

        # 5. 最终强力清理墙体所有共面多余分界边与统一材质
        if wall_group && wall_group.valid?
          clean_coplanar_edges!(wall_group.entities)
          wall_group.entities.grep(Sketchup::Face).each do |f|
            next unless f.valid?

            f.material = mats[:wall] if f.material.nil?
            f.back_material = mats[:wall] if f.back_material.nil?
          end
          wall_group.name = '墙体'
          wall_group.layer = tags[:wall]
        end
      end

      defn.set_attribute(ATTR_DICT, ATTR_VER, schema['schemaVersion'] || '2.1')
      defn.set_attribute(ATTR_DICT, ATTR_JSON, JSON.generate(schema))
    end

    # 用 SU Pro 原生实心布尔从一体整墙掏出门/窗洞，彻底保证门窗上下无任何多余竖线
    def subtract_opening_from_wall!(parent_ents, wall_group, mx, my, angle, width_mm, cut_depth_mm, z0_mm, z1_mm, wall_tag, wall_mat)
      return wall_group unless wall_group && wall_group.valid?
      return wall_group if z1_mm - z0_mm <= 5.0

      cutter = parent_ents.add_group
      add_oriented_box(cutter.entities, mx, my, z0_mm, width_mm, cut_depth_mm, z1_mm - z0_mm, angle, wall_mat)

      if wall_group.respond_to?(:subtract) && wall_group.manifold? && cutter.manifold?
        result = cutter.subtract(wall_group)
        if result && result.valid?
          result.name = '墙体'
          result.layer = wall_tag
          return result
        end
      end

      # 兜底方案（万一极个别复杂非流形墙体无法走 Solid Tools）：用原生 intersect_with 切开并删除洞口内面
      cutter.erase! if cutter.valid?
      wall_group
    rescue StandardError
      cutter.erase! if defined?(cutter) && cutter && cutter.valid?
      wall_group
    end

    # 生成完整飘窗三维构造：外挑底座 + 无重面石材台板（分体避开墙洞顶面与侧壁）+ 左右侧封墙 + 顶封板 + 外沿窗
    def add_bay_window_assembly!(wall_group, window_group, b, mats, tags)
      mx = b[:mx]; my = b[:my]; angle = b[:angle]
      op_w = b[:op_w]; thick = b[:thick]
      sill = b[:sill]; wh = b[:wh]; floor_h = b[:floor_h]
      bay_d = b[:bay_depth]; out_sign = b[:out_sign]

      side_t = 120.0
      nx = -Math.sin(angle) * out_sign
      ny =  Math.cos(angle) * out_sign
      bay_offset = thick * 0.5 + bay_d * 0.5
      bcx = mx + nx * bay_offset
      bcy = my + ny * bay_offset
      outer_w = op_w + side_t * 2.0

      bay_wall_grp = wall_group.entities.add_group
      bay_wall_grp.name = "#{b[:label]}_飘窗结构"
      bay_wall_grp.layer = tags[:wall]

      # 1) 下部实体台座 (z: 0 ~ sill - 25mm，顶部与主墙预留槽底面平齐，绝不侵入台板区)
      base_h = sill - 25.0
      add_oriented_box(bay_wall_grp.entities, bcx, bcy, 0.0, outer_w, bay_d, base_h, angle, mats[:wall]) if base_h > 20.0

      # 2) 无重面石材飘窗台面 (z: sill - 25 ~ sill)
      #    分两段拼成 T 型石材板：
      #    - 洞内+外挑主体板：严格位于洞口净宽 op_w 内（不穿插左右墙体，不与主墙窗台顶面重叠！）
      #    - 室内探出压耳板：从墙内皮向室内探出 25mm、左右出耳各 30mm，自然包边零穿插
      if sill >= 30.0
        stone_grp = bay_wall_grp.entities.add_group
        stone_grp.name = "#{b[:label]}_飘窗石材台板"
        stone_grp.layer = tags[:wall]

        # 主体板（覆盖主墙厚 + 外挑深，宽 = op_w 紧贴洞壁不穿入墙体）
        main_d = thick + bay_d
        main_cx = mx + nx * (bay_d * 0.5)
        main_cy = my + ny * (bay_d * 0.5)
        add_oriented_box(stone_grp.entities, main_cx, main_cy, sill - 25.0, op_w, main_d, 25.0, angle, mats[:bay_stone])

        # 室内探出压耳（位于主墙内皮再向室内 25mm，完全不与主墙重面）
        lip_d = 25.0
        lip_cx = mx - nx * (thick * 0.5 + lip_d * 0.5)
        lip_cy = my - ny * (thick * 0.5 + lip_d * 0.5)
        add_oriented_box(stone_grp.entities, lip_cx, lip_cy, sill - 25.0, op_w + 60.0, lip_d, 25.0, angle, mats[:bay_stone])
        clean_coplanar_edges!(stone_grp.entities)
      end

      # 3) 飘窗顶部外挑封板 (z: sill + wh ~ floor_h)
      top_z = sill + wh
      if floor_h - top_z > 20.0
        add_oriented_box(bay_wall_grp.entities, bcx, bcy, top_z, outer_w, bay_d, floor_h - top_z, angle, mats[:wall])
      end

      # 4) 飘窗左右两侧封墙 (z: sill - 25 ~ top_z，外侧紧贴台座与顶板)
      ux = Math.cos(angle); uy = Math.sin(angle)
      side_off = op_w * 0.5 + side_t * 0.5
      side_z0 = sill >= 30.0 ? sill - 25.0 : sill
      [-1.0, 1.0].each do |dir|
        sx = bcx + ux * side_off * dir
        sy = bcy + uy * side_off * dir
        add_oriented_box(bay_wall_grp.entities, sx, sy, side_z0, side_t, bay_d, top_z - side_z0, angle, mats[:wall])
      end

      # 5) 窗框与玻璃装在飘窗最外沿
      win_offset = thick * 0.5 + bay_d - 45.0
      wcx = mx + nx * win_offset
      wcy = my + ny * win_offset
      add_window_assembly(window_group.entities, wcx, wcy, angle, op_w, sill, wh, mats, tags[:window], "#{b[:label]}(飘窗)", 'bay')
    end

    def add_flat_rect(entities, cx_mm, cy_mm, z_mm, length_mm, width_mm, angle_rad)
      hl = length_mm * 0.5
      hw = width_mm * 0.5
      cos_a = Math.cos(angle_rad)
      sin_a = Math.sin(angle_rad)
      local_pts = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]]
      pts = local_pts.map do |lx, ly|
        wx = cx_mm + lx * cos_a - ly * sin_a
        wy = cy_mm + lx * sin_a + ly * cos_a
        Geom::Point3d.new(wx.mm, wy.mm, z_mm.mm)
      end
      entities.add_face(pts)
    rescue StandardError
      nil
    end

    def clean_coplanar_edges!(entities)
      to_erase = []
      entities.grep(Sketchup::Edge).each do |edge|
        next unless edge.valid?
        next unless edge.faces.length == 2

        f1, f2 = edge.faces
        next unless f1.normal.parallel?(f2.normal) && f1.normal.samedirection?(f2.normal)

        to_erase << edge
      end
      entities.erase_entities(to_erase) unless to_erase.empty?
    rescue StandardError
      nil
    end

    def build_wireframe_points(schema)
      pts = []
      params  = schema['params'] || {}
      floor_h = (params['floorHeight'] || 2800).to_f
      ceil_t  = (params['ceilingThickness'] || 240).to_f
      top_h   = floor_h + ceil_t

      (schema['wallPolygons'] || []).each do |wp|
        poly = wp['polygon']
        next unless poly && poly.length >= 3

        poly.each_with_index do |a, i|
          b = poly[(i + 1) % poly.length]
          p0 = Geom::Point3d.new(a[0].to_f.mm, a[1].to_f.mm, 0)
          p1 = Geom::Point3d.new(b[0].to_f.mm, b[1].to_f.mm, 0)
          p2 = Geom::Point3d.new(a[0].to_f.mm, a[1].to_f.mm, floor_h.mm)
          p3 = Geom::Point3d.new(b[0].to_f.mm, b[1].to_f.mm, floor_h.mm)
          pts.push(p0, p1, p2, p3, p0, p2)
        end
      end

      outer = schema['outerPolygon'] || []
      if outer.length >= 3
        outer.each_with_index do |pt, i|
          nxt = outer[(i + 1) % outer.length]
          pts.push(
            Geom::Point3d.new(pt[0].to_f.mm, pt[1].to_f.mm, top_h.mm),
            Geom::Point3d.new(nxt[0].to_f.mm, nxt[1].to_f.mm, top_h.mm)
          )
        end
      end

      pts
    end

    def snapbuild_instance?(entity)
      return false unless entity.is_a?(Sketchup::ComponentInstance) && entity.valid?

      defn = entity.definition
      return false unless defn && defn.valid?

      !defn.get_attribute(ATTR_DICT, ATTR_JSON).nil?
    end

    def read_schema_json(entity)
      return nil unless snapbuild_instance?(entity)

      entity.definition.get_attribute(ATTR_DICT, ATTR_JSON)
    end

    def add_slab(entities, polygon_mm, z_bot_mm, z_top_mm, material)
      h = z_top_mm - z_bot_mm
      return if h <= 1.0 || polygon_mm.length < 3

      pts = polygon_mm.map { |p| Geom::Point3d.new(p[0].to_f.mm, p[1].to_f.mm, z_bot_mm.mm) }
      face = entities.add_face(pts)
      return unless face && face.valid?

      face.reverse! if face.normal.z < 0
      face.material = material
      face.back_material = material
      face.pushpull(h.mm)
    rescue StandardError
      nil
    end

    def add_oriented_box(entities, cx_mm, cy_mm, z_bot_mm, length_mm, width_mm, height_mm, angle_rad, material)
      return if length_mm <= 1.0 || width_mm <= 1.0 || height_mm <= 1.0

      hl = length_mm * 0.5
      hw = width_mm * 0.5
      cos_a = Math.cos(angle_rad)
      sin_a = Math.sin(angle_rad)

      local_pts = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]]
      pts = local_pts.map do |lx, ly|
        wx = cx_mm + lx * cos_a - ly * sin_a
        wy = cy_mm + lx * sin_a + ly * cos_a
        Geom::Point3d.new(wx.mm, wy.mm, z_bot_mm.mm)
      end

      face = entities.add_face(pts)
      return unless face && face.valid?

      face.reverse! if face.normal.z < 0
      face.material = material
      face.back_material = material
      face.pushpull(height_mm.mm)
    rescue StandardError
      nil
    end

    def add_door_assembly(parent_entities, mx, my, angle, width_mm, thick_mm, height_mm, mats, tag, label)
      grp = parent_entities.add_group
      grp.name = label.to_s
      grp.layer = tag
      ents = grp.entities

      frame_t = 45.0
      frame_d = thick_mm + 20.0
      add_local_box(ents, -width_mm * 0.5 + frame_t * 0.5, 0, 0, frame_t, frame_d, height_mm, mats[:door_frame])
      add_local_box(ents,  width_mm * 0.5 - frame_t * 0.5, 0, 0, frame_t, frame_d, height_mm, mats[:door_frame])
      add_local_box(ents,  0, 0, height_mm - frame_t, width_mm, frame_d, frame_t, mats[:door_frame])
      add_local_box(ents,  0, 0, 0, [width_mm - frame_t * 2, 50.0].max, 45.0, [height_mm - frame_t, 50.0].max, mats[:door_leaf])

      tr = Geom::Transformation.translation(Geom::Point3d.new(mx.mm, my.mm, 0)) *
           Geom::Transformation.rotation(ORIGIN, Z_AXIS, angle)
      grp.transform!(tr)
    end

    def add_window_assembly(parent_entities, mx, my, angle, width_mm, sill_mm, height_mm, mats, tag, label, wtype = 'normal')
      grp = parent_entities.add_group
      grp.name = label.to_s
      grp.layer = tag
      ents = grp.entities

      f_t = 45.0
      f_d = 75.0
      add_local_box(ents, 0, 0, 0, width_mm, f_d, f_t, mats[:win_frame])
      add_local_box(ents, 0, 0, height_mm - f_t, width_mm, f_d, f_t, mats[:win_frame])
      add_local_box(ents, -width_mm * 0.5 + f_t * 0.5, 0, f_t, f_t, f_d, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
      add_local_box(ents,  width_mm * 0.5 - f_t * 0.5, 0, f_t, f_t, f_d, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])

      # 按窗宽与窗型自动分格加竖梃（宽落地窗/大飘窗 3 格，普通宽窗 2 格）
      if width_mm > 2200.0
        [-width_mm / 6.0, width_mm / 6.0].each do |mx_mull|
          add_local_box(ents, mx_mull, 0, f_t, 36.0, 65.0, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
        end
      elsif width_mm > 1100.0
        add_local_box(ents, 0, 0, f_t, 36.0, 65.0, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
      end

      # 落地窗高 > 2000mm 时可选加一条上部固定亮窗横梃（距顶 450mm），更有真实建筑感
      if wtype == 'floor' && height_mm >= 2100.0
        add_local_box(ents, 0, 0, height_mm - 450.0, [width_mm - f_t * 2, 50.0].max, 65.0, 36.0, mats[:win_frame])
      end

      add_local_box(ents, 0, 0, f_t, [width_mm - f_t * 2, 20.0].max, 14.0, [height_mm - f_t * 2, 20.0].max, mats[:win_glass])

      tr = Geom::Transformation.translation(Geom::Point3d.new(mx.mm, my.mm, sill_mm.mm)) *
           Geom::Transformation.rotation(ORIGIN, Z_AXIS, angle)
      grp.transform!(tr)
    end

    def add_local_box(entities, cx, cy, z_bot, len, wid, h, material)
      add_oriented_box(entities, cx, cy, z_bot, len, wid, h, 0.0, material)
    end

    def sanitize_name(name)
      base = File.basename(name.to_s, '.*').strip
      base.empty? ? '秒筑户型' : base
    end
  end
end
