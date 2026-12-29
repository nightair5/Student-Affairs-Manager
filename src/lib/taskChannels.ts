import type { Task } from '../types'

// The compatibility view has names and IDs, but only confirmed v8 materials
// own the channel. Never transfer one known destination to an unlabelled file.
export function taskChannels(task: Task, channels?: ReadonlyMap<string, string>) {
  if (!channels?.size || !task.materials.length) return ''
  const routed = task.materials.flatMap(material => {
    const channel = channels.get(material.id)?.trim()
    return channel ? [{ name: material.name, channel }] : []
  })
  if (!routed.length) return ''
  if (routed.length === task.materials.length && routed.every(entry => entry.channel === routed[0].channel)) {
    return '提交至' + routed[0].channel
  }
  return routed.map(entry => entry.name + '交至' + entry.channel).join('、')
}
