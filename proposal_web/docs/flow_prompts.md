# Google Flow 1:1 透视锁死生图清单

> 适用户型：南北通透三居室 · 3D 交互空间提案（房高 2800mm · 飘窗 650mm）

## 3 步零跳帧出日夜实景

1. 打开 `http://127.0.0.1:8789/`，点击下方任意空间卡片（客餐厅 / 主卧 / 衣帽间书房 / 玄关厨房），点击右侧 **「导出 16:9 白模底图」** 保存 PNG。
2. 打开 **Google Flow**，将导出的白模底图作为 **第 1 张参考图**（可附 2~4 张软装材质参考图），复制粘贴对应 **日景提示词** 生成 16:9 2K 实景图，保存到 `proposal_web/renders/<id>_day.jpg`（也可直接拖进网页滑块叠图校验 1:1 透视）。
3. 透视验收无误后，将日景图作为参考图 1，复制粘贴 **夜景提示词** 生成同机位夜景，保存到 `proposal_web/renders/<id>_night.jpg`，刷新网页即可体验 1:1 小人带路、镜头俯冲与日夜零跳帧叠化。

---

## 1. 客餐厅大横贯 · 移动电视与南阳台

- 白模底图：`living_dining_base_16x9.png`
- 日景保存：`proposal_web/renders/living_dining_day.jpg`
- 夜景保存：`proposal_web/renders/living_dining_night.jpg`

### 日景提示词（第 1 参考图 = 白模底图）
```text
Interior architectural photography, strictly preserving exact 1:1 perspective, walls, openings, floor-to-ceiling south balcony window straight ahead, 3-seat sofa along the LEFT east wall, angled freestanding mobile TV along the RIGHT west side, and nesting coffee tables in center from reference white model image 1. Warm minimalist contemporary residential style, matte warm-white plaster walls (#F4F1EA), natural light oak wood flooring, cream linen 3-seat sofa, minimalist double nesting coffee tables, sheer white curtains filtering natural afternoon daylight, soft architectural shadows, 24mm lens, eye-level 1.45m, ultra-clean editorial photography, 2K, 16:9. Do NOT alter wall geometry, window frame, or furniture positions.
```

### 夜景提示词（第 1 参考图 = 已验收日景图）
```text
Exact same camera angle, perspective, furniture, textures, and composition as reference daylight photo 1, transformed into cozy blue-hour evening atmosphere. Warm 2700K indirect LED cove lighting along ceiling and curtain pelmet, warm floor lamp glow beside sofa, soft ambient moonlight blue sky outside balcony glass, zero shift in geometry or furniture placement, architectural night photography, 2K, 16:9.
```

---

## 2. 主卧套间 · 650mm 飘窗与次净衣区

- 白模底图：`master_bedroom_base_16x9.png`
- 日景保存：`proposal_web/renders/master_bedroom_day.jpg`
- 夜景保存：`proposal_web/renders/master_bedroom_night.jpg`

### 日景提示词（第 1 参考图 = 白模底图）
```text
Interior architectural photography of a serene master bedroom, strictly locked 1:1 to reference white model image 1: bed headboard on the LEFT east wall with twin nightstands, 650mm high bay window ahead on south wall with side recessed cabinet on the left corner, exact wall and opening proportions. Warm oatmeal matte walls (#EDE8E0), natural oak flooring, soft beige upholstered bed with crisp linen bedding, sheer curtains diffusing warm morning sunlight, 24mm lens, eye-level 1.42m, 2K, 16:9. Do NOT move bed, bay window, or walls.
```

### 夜景提示词（第 1 参考图 = 已验收日景图）
```text
Exact same master bedroom camera angle, furniture, and textiles as reference daylight photo 1, transformed to tranquil night mood. Warm 2700K pendant bedside lamps and hidden headboard grazing light strip, deep twilight blue outside the 650mm bay window, cozy intimate shadows, 0% geometry drift, 2K, 16:9.
```

---

## 3. 衣帽间 / 书房 · 整排通顶柜与 L 型书桌

- 白模底图：`study_cloakroom_base_16x9.png`
- 日景保存：`proposal_web/renders/study_cloakroom_day.jpg`
- 夜景保存：`proposal_web/renders/study_cloakroom_night.jpg`

### 日景提示词（第 1 参考图 = 白模底图）
```text
Interior architectural photography of a combined walk-in closet and home study, strictly locked 1:1 to reference white model image 1: full-height handleless wardrobe wall along north right side, L-shaped wooden desk along west and south walls with ergonomic study chairs and south window. Warm off-white matte cabinetry (#F2EFE9), natural walnut desk top, soft daylight from left window, clean minimalist lines, 24mm lens, 2K, 16:9. Preserve exact cabinet and desk geometry.
```

### 夜景提示词（第 1 参考图 = 已验收日景图）
```text
Exact same study and walk-in closet photo as reference daylight image 1 in evening lighting. Warm 2700K linear LED shelf/desk task lighting and recessed ceiling spots, soft night sky outside window, zero change in wardrobe doors, desk, or chairs, 2K, 16:9.
```

---

## 4. 玄关与厨房 · 三联动推拉门与餐厨互动

- 白模底图：`kitchen_entry_base_16x9.png`
- 日景保存：`proposal_web/renders/kitchen_entry_day.jpg`
- 夜景保存：`proposal_web/renders/kitchen_entry_night.jpg`

### 日景提示词（第 1 参考图 = 白模底图）
```text
Interior architectural photography looking from dining room east toward entry foyer and kitchen, strictly locked 1:1 to reference white model image 1: ultra-slim black-framed 3-panel glass sliding door separating foyer and kitchen, U-shaped minimalist kitchen cabinetry with tall cabinet and stove, entry console with greenery on right. Warm minimal palette, light grey sintered stone countertops, natural daylight from kitchen south window, 24mm lens, 2K, 16:9. Keep exact door frame and cabinet geometry.
```

### 夜景提示词（第 1 参考图 = 已验收日景图）
```text
Exact same entry and kitchen view as reference daylight photo 1 transformed to warm evening lighting. 3000K under-cabinet task strip light illuminating kitchen counter, warm ceiling downlights reflecting softly on glass sliding door, zero shift in geometry or cabinets, 2K, 16:9.
```
