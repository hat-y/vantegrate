import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import { getContactDisplay, getInitials } from '../format';

const base = (over: Partial<Conversation>): Conversation =>
  ({
    id: 'c1',
    manyChatId: 'k',
    phoneNumber: '5493415550142',
    subscriberId: null,
    displayName: null,
    channel: 'Whatsapp',
    ...over,
  }) as Conversation;

describe('getContactDisplay', () => {
  it('formats a WhatsApp session key as a phone', () => {
    expect(getContactDisplay(base({}))).toEqual({ title: '+54 9 34 1555-0142', subtitle: 'WhatsApp' });
    expect(getContactDisplay(base({ displayName: 'Carolina' }))).toEqual({
      title: 'Carolina',
      subtitle: '+54 9 34 1555-0142',
    });
  });

  it.each(['Web', 'web', 'webchat'])('never shows a web chat session id (%s) as a phone', (channel) => {
    const anonymous = getContactDisplay(base({ channel }));
    expect(anonymous).toEqual({ title: 'Visitante web', subtitle: 'Web chat' });
    expect(getContactDisplay(base({ channel, displayName: 'Lucía' }))).toEqual({ title: 'Lucía', subtitle: 'Web chat' });
  });

  it('does not format the subscriber id of other channels as a phone', () => {
    expect(getContactDisplay(base({ channel: 'Instagram' }))).toEqual({ title: 'Instagram', subtitle: '' });
    expect(getContactDisplay(base({ channel: 'Instagram', displayName: 'ana_ig' }))).toEqual({
      title: 'ana_ig',
      subtitle: 'Instagram',
    });
  });
});

describe('getInitials', () => {
  it('takes the last digits of the phone only for WhatsApp, and never for a web session', () => {
    expect(getInitials({ displayName: null, phoneNumber: '5493415550142', channel: 'Whatsapp' })).toBe('42');
    expect(getInitials({ displayName: null, phoneNumber: '5493415550142', channel: 'Web' })).toBe('?');
    expect(getInitials({ displayName: 'Lucía Paz', phoneNumber: '5493415550142', channel: 'Web' })).toBe('LP');
  });
});

describe('getContactDisplay of an email conversation', () => {
  it('shows the sender address as the name and «Correo» as the channel, never the hashed session key', () => {
    const key = '0190f3c27a117c3e9d415b7a2f0e6a01:3f4a9c1d2e5b6a7c8d9e0f1a2b3c4d5e';
    expect(
      getContactDisplay(base({ channel: 'Email', phoneNumber: key, displayName: 'ana@proveedor.test' })),
    ).toEqual({ title: 'ana@proveedor.test', subtitle: 'Correo' });
    expect(getContactDisplay(base({ channel: 'Email', phoneNumber: key }))).toEqual({
      title: 'Correo',
      subtitle: '',
    });
  });
});
