import { library } from './library'
import { File, Paths } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'

export async function snapshot(camera) {
  const shot = await camera.takePictureAsync({
    quality: 0.85,
    pictureRef: true,
    shutterSound: false,
    exif: false,
  })
  let operation, image
  try {
    operation = ImageManipulator.manipulate(shot, { maxWidth: 640, maxHeight: 640 })
    image = await operation.renderAsync()
    const frame = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.72, base64: true })
    const temp = new File(frame.uri)
    if (temp.exists) temp.delete()
    return frame.base64
  } finally {
    image?.release()
    operation?.release()
    shot.release()
  }
}

export const { listMaps, readMap, saveMap, deleteMap } = library(File, Paths.document)
