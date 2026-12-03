import { mascot } from './mascot.js';

// 두 대화 화면은 같은 캐릭터와 장식 배경을 사용한다.
export const chatAurora = '<div aria-hidden="true" class="conv-chat-aurora"><span class="chat-aurora-veil chat-aurora-blue"></span><span class="chat-aurora-veil chat-aurora-lilac"></span></div>';
export function chatAvatar(header = false) {
  return `<span aria-hidden="true" class="${header ? 'conv-mascot' : 'conv-mascot hc-assistant-avatar'}">${mascot('welcome')}</span>`;
}
