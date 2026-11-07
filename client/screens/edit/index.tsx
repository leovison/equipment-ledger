import { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, KeyboardAvoidingView, Platform } from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NuclearHeader, NUCLEAR_BLUE } from '@/components/NuclearHeader';
import { Button, TextField, Label, Input, TextArea } from '@/heroui';
import {
  Equipment,
  getEquipmentById,
  createEquipment,
  updateEquipment,
  persistImage,
  persistVideo,
} from '@/utils/database';
import {
  MprRecord,
  getMprById,
  createMpr,
  updateMpr,
} from '@/utils/mpr-database';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';

const LEVEL_OPTIONS = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'A', 'B', 'C', '1', '2', '3'];

type RecordType = 'equipment' | 'mpr';

/** 图片选择/拍照共用逻辑（含视频：相册视频、录制视频） */
function useImagePicker() {
  const [saving, setSaving] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [videos, setVideos] = useState<string[]>([]);

  const pickImages = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 0.85,
      selectionLimit: 10 - images.length,
    });
    if (result.canceled) return;
    const newUris = result.assets.map((a) => a.uri).filter(Boolean);
    if (newUris.length === 0) return;
    setSaving(true);
    try {
      const persisted: string[] = [];
      for (const uri of newUris) {
        persisted.push(await persistImage(uri));
      }
      setImages((prev) => [...prev, ...persisted]);
      Toast.show({ type: 'success', text1: `已添加 ${persisted.length} 张图片`, position: 'bottom' });
    } catch (e) {
      Toast.show({ type: 'error', text1: '图片保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, [images.length]);

  const takePhoto = useCallback(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Toast.show({ type: 'error', text1: '需要相机权限才能拍照', position: 'bottom' });
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 0.85,
    });
    if (result.canceled) return;
    const uri = result.assets[0]?.uri;
    if (!uri) return;
    setSaving(true);
    try {
      const persisted = await persistImage(uri);
      setImages((prev) => [...prev, persisted]);
      Toast.show({ type: 'success', text1: '已添加照片', position: 'bottom' });
    } catch (e) {
      Toast.show({ type: 'error', text1: '照片保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, []);

  const pickVideos = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsMultipleSelection: true,
      selectionLimit: 10 - videos.length,
    });
    if (result.canceled) return;
    const newUris = result.assets.map((a) => a.uri).filter(Boolean);
    if (newUris.length === 0) return;
    setSaving(true);
    try {
      const persisted: string[] = [];
      for (const uri of newUris) {
        persisted.push(await persistVideo(uri));
      }
      setVideos((prev) => [...prev, ...persisted]);
      Toast.show({ type: 'success', text1: `已添加 ${persisted.length} 个视频`, position: 'bottom' });
    } catch (e) {
      Toast.show({ type: 'error', text1: '视频保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, [videos.length]);

  const recordVideo = useCallback(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Toast.show({ type: 'error', text1: '需要相机权限才能录制视频', position: 'bottom' });
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['videos'],
      videoMaxDuration: 60,
    });
    if (result.canceled) return;
    const uri = result.assets[0]?.uri;
    if (!uri) return;
    setSaving(true);
    try {
      const persisted = await persistVideo(uri);
      setVideos((prev) => [...prev, persisted]);
      Toast.show({ type: 'success', text1: '已添加视频', position: 'bottom' });
    } catch (e) {
      Toast.show({ type: 'error', text1: '视频保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, []);

  const removeImage = useCallback((index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const removeVideo = useCallback((index: number) => {
    setVideos((prev) => prev.filter((_, i) => i !== index));
  }, []);

  return {
    images,
    videos,
    setImages,
    setVideos,
    pickImages,
    takePhoto,
    pickVideos,
    recordVideo,
    removeImage,
    removeVideo,
    saving,
  };
}

function ImageSection({ images, videos, pickImages, takePhoto, pickVideos, recordVideo, removeImage, removeVideo }: {
  images: string[];
  videos: string[];
  pickImages: () => void;
  takePhoto: () => void;
  pickVideos: () => void;
  recordVideo: () => void;
  removeImage: (i: number) => void;
  removeVideo: (i: number) => void;
}) {
  return (
    <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
      <View className="flex-row items-center justify-between mb-3">
        <Text className="text-foreground font-semibold">现场图片（{images.length}）</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {images.map((img, i) => (
          <View key={`${img}-${i}`} className="relative">
            <Image source={img} className="w-[92px] h-[92px] rounded-lg bg-background-tertiary" contentFit="cover" />
            <Pressable
              onPress={() => removeImage(i)}
              className="absolute top-1 right-1 bg-black/60 rounded-full w-6 h-6 items-center justify-center active:opacity-70"
            >
              <Ionicons name="close" size={14} color="#FFFFFF" />
            </Pressable>
          </View>
        ))}
        {images.length < 10 ? (
          <>
            <Pressable onPress={takePhoto} className="w-[92px] h-[92px] rounded-lg border border-dashed border-accent/50 items-center justify-center active:bg-accent-soft">
              <Ionicons name="camera-outline" size={26} color={NUCLEAR_BLUE} />
              <Text className="text-accent text-xs mt-1">拍照</Text>
            </Pressable>
            <Pressable onPress={pickImages} className="w-[92px] h-[92px] rounded-lg border border-dashed border-accent/50 items-center justify-center active:bg-accent-soft">
              <Ionicons name="images-outline" size={26} color={NUCLEAR_BLUE} />
              <Text className="text-accent text-xs mt-1">相册</Text>
            </Pressable>
          </>
        ) : null}
      </View>

      <View className="flex-row items-center justify-between mt-4 mb-2">
        <Text className="text-foreground font-semibold">现场视频（{videos.length}）</Text>
      </View>
      {videos.length > 0 ? (
        <View className="gap-2">
          {videos.map((video, i) => (
            <View key={`${video}-${i}`} className="flex-row items-center gap-2 bg-background rounded-lg border border-separator px-3 py-2">
              <Ionicons name="videocam" size={20} color={NUCLEAR_BLUE} />
              <Text className="text-foreground text-sm flex-1" numberOfLines={1}>
                视频 {i + 1}
              </Text>
              <Pressable
                onPress={() => removeVideo(i)}
                className="bg-black/60 rounded-full w-6 h-6 items-center justify-center active:opacity-70"
              >
                <Ionicons name="close" size={14} color="#FFFFFF" />
              </Pressable>
            </View>
          ))}
        </View>
      ) : (
        <Text className="text-muted text-sm py-1">暂无视频，可选择相册视频或现场录制</Text>
      )}
      {videos.length < 10 ? (
        <View className="flex-row gap-2 mt-2">
          <Pressable onPress={pickVideos} className="flex-1 flex-row items-center justify-center py-2.5 rounded-lg border border-dashed border-accent/50 active:bg-accent-soft">
            <Ionicons name="videocam-outline" size={18} color={NUCLEAR_BLUE} />
            <Text className="text-accent text-xs ml-1">相册视频</Text>
          </Pressable>
          <Pressable onPress={recordVideo} className="flex-1 flex-row items-center justify-center py-2.5 rounded-lg border border-dashed border-accent/50 active:bg-accent-soft">
            <Ionicons name="recording-outline" size={18} color={NUCLEAR_BLUE} />
            <Text className="text-accent text-xs ml-1">录制视频</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** 设备（EQL）表单 */
function EquipmentForm({
  id,
  initialCode,
  initialName,
}: {
  id?: number;
  initialCode?: string;
  initialName?: string;
}) {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const isEdit = !!id;
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);

  const [code, setCode] = useState(initialCode ?? '');
  const [name, setName] = useState(initialName ?? '');
  const [bodyLocation, setBodyLocation] = useState('');
  const [operatorLocation, setOperatorLocation] = useState('');
  const [powerLocation, setPowerLocation] = useState('');
  const [gasLocation, setGasLocation] = useState('');
  const [level, setLevel] = useState('');
  const [remark, setRemark] = useState('');
  const imagePicker = useImagePicker();

  useEffect(() => {
    if (!isEdit) return;
    (async () => {
      const data = await getEquipmentById(Number(id));
      if (data) {
        setCode(data.code);
        setName(data.name);
        setBodyLocation(data.body_location);
        setOperatorLocation(data.operator_location);
        setPowerLocation(data.power_location);
        setGasLocation(data.gas_location);
        setLevel(data.level);
        setRemark(data.remark);
        imagePicker.setImages(data.images);
        imagePicker.setVideos(data.videos);
      }
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isEdit]);

  const handleSave = useCallback(async () => {
    if (!name.trim() && !code.trim()) {
      Toast.show({ type: 'error', text1: '请至少填写名称或编码', position: 'bottom' });
      return;
    }
    setSaving(true);
    try {
      const input = {
        code,
        name,
        body_location: bodyLocation,
        operator_location: operatorLocation,
        power_location: powerLocation,
        gas_location: gasLocation,
        level,
        remark,
        images: imagePicker.images,
        videos: imagePicker.videos,
      };
      if (isEdit) {
        await updateEquipment(Number(id), input);
        Toast.show({ type: 'success', text1: '修改已保存', position: 'bottom' });
      } else {
        const created = await createEquipment(input);
        Toast.show({ type: 'success', text1: '已新增设备', text2: created.code, position: 'bottom' });
      }
      router.back();
    } catch (e) {
      Toast.show({ type: 'error', text1: '保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, [code, name, bodyLocation, operatorLocation, powerLocation, gasLocation, level, remark, imagePicker.images, imagePicker.videos, isEdit, id, router]);

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center">
        <Text className="text-muted">加载中…</Text>
      </View>
    );
  }

  return (
    <>
      <NuclearHeader
        title={isEdit ? '修改设备' : '新增设备'}
        onBack={() => router.back()}
        actionLabel={saving ? '保存中…' : '保存'}
        onAction={handleSave}
        actionDisabled={saving}
      />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 60 }}
      >
        <View className="bg-surface rounded-xl border border-separator p-4 mb-4 gap-3">
          <TextField>
            <Label>分级</Label>
            <Input value={level} onChangeText={setLevel} placeholder="如 Ⅰ / A / 1" />
          </TextField>
          <View className="flex-row flex-wrap gap-1.5">
            {LEVEL_OPTIONS.map((lv) => (
              <Pressable
                key={lv}
                onPress={() => setLevel(level === lv ? '' : lv)}
                className={`rounded-full px-3 py-1 border ${level === lv ? 'bg-accent border-accent' : 'bg-background border-separator'}`}
              >
                <Text className={`text-xs ${level === lv ? 'text-white font-medium' : 'text-foreground'}`}>{lv}</Text>
              </Pressable>
            ))}
          </View>
          <TextField>
            <Label>编码 *</Label>
            <Input value={code} onChangeText={setCode} placeholder="设备唯一编码，可扫码自动填入" />
          </TextField>
          <TextField>
            <Label>名称 *</Label>
            <Input value={name} onChangeText={setName} placeholder="设备名称" />
          </TextField>
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4 gap-3">
          <Text className="text-foreground font-semibold">位置信息（选填）</Text>
          <TextField>
            <Label>本体位置</Label>
            <Input value={bodyLocation} onChangeText={setBodyLocation} placeholder="如：1号机组/反应堆厂房…" />
          </TextField>
          <TextField>
            <Label>操作机构位置</Label>
            <Input value={operatorLocation} onChangeText={setOperatorLocation} placeholder="操作机构所在位置" />
          </TextField>
          <TextField>
            <Label>供电位置</Label>
            <Input value={powerLocation} onChangeText={setPowerLocation} placeholder="供电设备所在位置" />
          </TextField>
          <TextField>
            <Label>气源位置</Label>
            <Input value={gasLocation} onChangeText={setGasLocation} placeholder="气源所在位置" />
          </TextField>
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <TextField>
            <Label>备注信息</Label>
            <TextArea value={remark} onChangeText={setRemark} placeholder="填写其他需要说明的信息" numberOfLines={4} />
          </TextField>
        </View>

        <ImageSection
          images={imagePicker.images}
          videos={imagePicker.videos}
          pickImages={imagePicker.pickImages}
          takePhoto={imagePicker.takePhoto}
          pickVideos={imagePicker.pickVideos}
          recordVideo={imagePicker.recordVideo}
          removeImage={imagePicker.removeImage}
          removeVideo={imagePicker.removeVideo}
        />

        <Button size="lg" onPress={handleSave} isDisabled={saving}>
          <Button.Label>{saving ? '保存中…' : isEdit ? '保存修改' : '保存并新增'}</Button.Label>
        </Button>
      </ScrollView>
    </>
  );
}

/** PMS 表单 */
function MprForm({
  id,
  initialCode,
}: {
  id?: number;
  initialCode?: string;
}) {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const isEdit = !!id;
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);

  const [code, setCode] = useState(initialCode ?? '');
  const [name, setName] = useState('');
  const [range, setRange] = useState('');
  const [setValue, setSetValue] = useState('');
  const [alarm, setAlarm] = useState('');
  const [remark, setRemark] = useState('');
  const imagePicker = useImagePicker();

  useEffect(() => {
    if (!isEdit) return;
    (async () => {
      const data = await getMprById(Number(id));
      if (data) {
        setCode(data.code);
        setName(data.name);
        setRange(data.range);
        setSetValue(data.set_value);
        setAlarm(data.alarm);
        setRemark(data.remark);
        imagePicker.setImages(data.images);
        imagePicker.setVideos(data.videos);
      }
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isEdit]);

  const handleSave = useCallback(async () => {
    if (!name.trim() && !code.trim()) {
      Toast.show({ type: 'error', text1: '请至少填写名称或编码', position: 'bottom' });
      return;
    }
    setSaving(true);
    try {
      const input = {
        code,
        name,
        range,
        set_value: setValue,
        alarm,
        remark,
        images: imagePicker.images,
        videos: imagePicker.videos,
      };
      if (isEdit) {
        await updateMpr(Number(id), input);
        Toast.show({ type: 'success', text1: '修改已保存', position: 'bottom' });
      } else {
        const created = await createMpr(input);
        Toast.show({ type: 'success', text1: '已新增 PMS 记录', text2: created.code, position: 'bottom' });
      }
      router.back();
    } catch (e) {
      Toast.show({ type: 'error', text1: '保存失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setSaving(false);
    }
  }, [code, name, range, setValue, alarm, remark, imagePicker.images, imagePicker.videos, isEdit, id, router]);

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center">
        <Text className="text-muted">加载中…</Text>
      </View>
    );
  }

  return (
    <>
      <NuclearHeader
        title={isEdit ? '修改 PMS 记录' : '新增 PMS 记录'}
        onBack={() => router.back()}
        actionLabel={saving ? '保存中…' : '保存'}
        onAction={handleSave}
        actionDisabled={saving}
      />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 60 }}
      >
        <View className="bg-surface rounded-xl border border-separator p-4 mb-4 gap-3">
          <TextField>
            <Label>编码 *</Label>
            <Input value={code} onChangeText={setCode} placeholder="PMS 唯一编码，可扫码自动填入" />
          </TextField>
          <TextField>
            <Label>名称 *</Label>
            <Input value={name} onChangeText={setName} placeholder="参数名称" />
          </TextField>
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4 gap-3">
          <Text className="text-foreground font-semibold">参数信息（选填）</Text>
          <TextField>
            <Label>范围</Label>
            <Input value={range} onChangeText={setRange} placeholder="如：0 ~ 100 MPa" />
          </TextField>
          <TextField>
            <Label>定值</Label>
            <Input value={setValue} onChangeText={setSetValue} placeholder="定值设定，如：50.0" />
          </TextField>
          <TextField>
            <Label>报警</Label>
            <Input value={alarm} onChangeText={setAlarm} placeholder="报警条件/报警值，如：> 90 报警" />
          </TextField>
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <TextField>
            <Label>备注信息</Label>
            <TextArea value={remark} onChangeText={setRemark} placeholder="填写其他需要说明的信息" numberOfLines={4} />
          </TextField>
        </View>

        <ImageSection
          images={imagePicker.images}
          videos={imagePicker.videos}
          pickImages={imagePicker.pickImages}
          takePhoto={imagePicker.takePhoto}
          pickVideos={imagePicker.pickVideos}
          recordVideo={imagePicker.recordVideo}
          removeImage={imagePicker.removeImage}
          removeVideo={imagePicker.removeVideo}
        />

        <Button size="lg" onPress={handleSave} isDisabled={saving}>
          <Button.Label>{saving ? '保存中…' : isEdit ? '保存修改' : '保存并新增'}</Button.Label>
        </Button>
      </ScrollView>
    </>
  );
}

export default function EditPage() {
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ id?: number; code?: string; name?: string; type?: string }>();
  const type: RecordType = params.type === 'mpr' ? 'mpr' : 'equipment';

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right']}>
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {type === 'mpr' ? (
          <MprForm id={params.id ? Number(params.id) : undefined} initialCode={params.code} />
        ) : (
          <EquipmentForm id={params.id ? Number(params.id) : undefined} initialCode={params.code} initialName={params.name} />
        )}
      </KeyboardAvoidingView>
    </Screen>
  );
}
