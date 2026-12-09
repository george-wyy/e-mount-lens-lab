# 3D asset licenses

| Path | Source | License |
|---|---|---|
| `people/Female_Adult_05`, `people/Male_Adult_01` | [Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox) (textures resized and converted to JPG/PNG) | MIT, Copyright (c) Microsoft Corporation |
| `ph/*`, `../tex/*`, `../hdri/*` | [Poly Haven](https://polyhaven.com) | CC0 1.0 |

The Rocketbox MIT license text: https://github.com/microsoft/Microsoft-Rocketbox/blob/master/LICENSE

## Café set (studio background)
- Poly Haven (CC0): WoodenTable_01, WoodenChair_01, Shelf_01, potted_plant_02, hanging_industrial_lamp, modern_arm_chair_01, lightbulb_01, ceramic_vase_01 (public/models/cafe/, 1k glTF); HDRI comfy_cafe (public/hdri/comfy_cafe_2k.hdr). https://polyhaven.com/license
- ambientCG (CC0): WoodFloor043, Plaster001 (public/tex/). https://docs.ambientcg.com/license/

## Studio characters (public/models/chars/) — AI 生成
- t_pixar / t_whale / t_lens / t_guy: original characters designed for this site (concept art generated with OpenAI image generation from the author's prompts), turned into 3D with **Tencent Hunyuan3D** web image-to-3D (V3.6) on 2026-12-08. **AI-generated content (AI 生成).** Rights per the Hunyuan3D user agreement (2025-05-26) §5.3 belong to the author; the AI label is kept in each file's `asset.copyright` / `asset.extras.aiGenerated`. Mesh reduced with glTF-Transform. Not licensed for training AI models.
- Unused fallback code (src/views/chars.js `loadChar`) can recolour VRoid's CC0 sample avatars (opengameart.org/content/vroid-studio-cc0-models); those VRM files are not shipped.

## Sample photo (public/sample/refocal-35mm.jpg)
- A render of the studio character t_pixar in the café set from this site's own studio page (35 mm equivalent). **AI-generated character (AI 生成)**, see above.
