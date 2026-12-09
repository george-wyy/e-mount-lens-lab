#!/bin/bash
# Download the realistic studio assets:
#  - Microsoft Rocketbox avatars (MIT)  -> research/assets-raw/rocketbox -> public/models/people
#  - Poly Haven models / textures / HDRI (CC0) -> public/models/ph, public/tex, public/hdri
set -u
cd "$(dirname "$0")/.."
RAW=research/assets-raw
RB="https://media.githubusercontent.com/media/microsoft/Microsoft-Rocketbox/master/Assets/Avatars/Adults"
RBRAW="https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/master/Assets/Avatars/Adults"
mkdir -p $RAW/rocketbox public/models/people public/models/ph public/tex public/hdri

for A in Female_Adult_05 Male_Adult_01; do
  mkdir -p $RAW/rocketbox/$A public/models/people/$A
  [ -s $RAW/rocketbox/$A/$A.fbx ] || curl -sL -m 120 -o $RAW/rocketbox/$A/$A.fbx "$RBRAW/$A/Export/$A.fbx"
  # git-lfs pointer? then use the media host
  if head -c 40 $RAW/rocketbox/$A/$A.fbx | grep -q "git-lfs"; then curl -sL -m 120 -o $RAW/rocketbox/$A/$A.fbx "$RB/$A/Export/$A.fbx"; fi
  cp $RAW/rocketbox/$A/$A.fbx public/models/people/$A/$A.fbx
  for T in $(gh api "repos/microsoft/Microsoft-Rocketbox/contents/Assets/Avatars/Adults/$A/Textures" --jq '.[].name' | grep -E '(color|normal)\.tga$'); do
    [ -s $RAW/rocketbox/$A/$T ] || curl -sL -m 300 -o $RAW/rocketbox/$A/$T "$RBRAW/$A/Textures/$T"
    if head -c 40 $RAW/rocketbox/$A/$T | grep -q "git-lfs"; then curl -sL -m 300 -o $RAW/rocketbox/$A/$T "$RB/$A/Textures/$T"; fi
    out=public/models/people/$A/${T%.tga}
    if echo "$T" | grep -q opacity; then magick $RAW/rocketbox/$A/$T -resize 1024x1024 $out.png
    else magick $RAW/rocketbox/$A/$T -resize 2048x2048 -quality 88 $out.jpg; fi
    echo "tex $A/$T"
  done
done

ph_model() { # id
  local id=$1 dir=public/models/ph/$1
  mkdir -p $dir
  curl -s -m 30 -H "User-Agent: lens-lab-local" "https://api.polyhaven.com/files/$id" -o /tmp/ph_$id.json 2>/dev/null || return
  python3 - "$id" "$dir" <<'PY'
import json,sys,os,subprocess
id,dir=sys.argv[1],sys.argv[2]
d=json.load(open(f'/tmp/ph_{id}.json'))
g=d['gltf']['1k']['gltf']
jobs=[(g['url'],os.path.join(dir,f'{id}.gltf'))]+[(v['url'],os.path.join(dir,k)) for k,v in g.get('include',{}).items()]
for url,path in jobs:
    os.makedirs(os.path.dirname(path),exist_ok=True)
    if not os.path.exists(path) or os.path.getsize(path)==0:
        subprocess.run(['curl','-sL','-m','180','-H','User-Agent: lens-lab-local','-o',path,url])
print('model',id,len(jobs),'files')
PY
}
for M in potted_plant_04 Sofa_01 wooden_bookshelf_worn side_table_01 mid_century_lounge_chair book_encyclopedia_set_01 hanging_picture_frame_01 modern_ceiling_lamp_01 coffee_table_round_01 ceramic_vase_02 desk_lamp_arm_01 potted_plant_02; do ph_model $M; done

ph_tex() { # id
  local id=$1
  mkdir -p public/tex/$id
  curl -s -m 30 -H "User-Agent: lens-lab-local" "https://api.polyhaven.com/files/$id" -o /tmp/pht_$id.json || return
  python3 - "$id" <<'PY'
import json,sys,os,subprocess
id=sys.argv[1]
d=json.load(open(f'/tmp/pht_{id}.json'))
for key,name in [('Diffuse','diff'),('nor_gl','nor'),('Rough','rough')]:
    if key in d and '1k' in d[key] and 'jpg' in d[key]['1k']:
        path=f'public/tex/{id}/{name}.jpg'
        if not os.path.exists(path): subprocess.run(['curl','-sL','-m','120','-H','User-Agent: lens-lab-local','-o',path,d[key]['1k']['jpg']['url']])
print('tex',id)
PY
}
for T in wood_floor_deck laminate_floor_02 beige_wall_001 painted_plaster_wall; do ph_tex $T; done

for H in brown_photostudio_02 lebombo; do
  [ -s public/hdri/$H.hdr ] || curl -sL -m 120 -H "User-Agent: lens-lab-local" -o public/hdri/$H.hdr "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/${H}_1k.hdr"
  echo "hdri $H"
done
# 换焦段: Depth Anything V2 Small (Apache-2.0) for local dev; the hosted site loads it from Hugging Face instead
DA=public/ml/depth-anything-v2-small
mkdir -p $DA/onnx
for f in config.json preprocessor_config.json onnx/model_fp16.onnx onnx/model_quantized.onnx; do
  [ -s $DA/$f ] || curl -sL -m 600 -o $DA/$f "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/$f"
done
echo "depth model $(du -sh $DA | cut -f1)"
# 换焦段: face landmarks (MediaPipe Face Landmarker, Apache-2.0) give the camera-to-face distance
mkdir -p public/models/mp/wasm
[ -s public/models/mp/face_landmarker.task ] || curl -sL -m 300 -o public/models/mp/face_landmarker.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.* public/models/mp/wasm/
# 换焦段 ground truth: a scanned real head (Lee Perry-Smith by Infinite Realities, CC BY 3.0, via the three.js examples)
mkdir -p public/models/head
for f in LeePerrySmith.glb Map-COL.jpg Infinite-Level_02_Tangent_SmoothUV.jpg; do
  [ -s public/models/head/$f ] || curl -sL -m 300 -o public/models/head/$f "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/LeePerrySmith/$f"
done
du -sh public/models public/tex public/hdri $RAW/rocketbox
