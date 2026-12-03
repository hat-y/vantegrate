---
version: 1
slug: "chat-channel-icons"
primary_target: "chat-channel-icons"
related_targets: ["src/custom/components/chat/ChannelGlyph.tsx","src/custom/components/chat/ChannelAvatar.tsx","public/channels"]
---

# Chat channel app icons

## Scope and mode
Operate. Inbox/thread contact avatars use each channel’s real app icon as the profile photo (circular fill), so operators scan WhatsApp / Instagram / TikTok at a glance.

## Outcome
Each conversation row and the thread header show the authentic app icon in the profile-photo slot — not initials with a corner badge.

## Approach
SVG assets under `public/channels/` (brand plate + official mark). `ChannelAvatar` renders the icon `object-cover` in a `rounded-full` frame like a contact photo; initials only when the channel is unknown. `ChannelGlyph` remains for compact standalone badges if needed.

## Anti-goals
Redesign the inbox chrome; invent fake logos; keep a tiny badge-on-initials treatment that reads as decoration instead of a profile photo.
