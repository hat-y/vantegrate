// Sample figures of the month (T15), built on the month the server answered with.
const daysUntilToday = (monthStart, today, value) =>
  Array.from({ length: Number(today.slice(8, 10)) }, (_, i) => ({
    day: `${monthStart.slice(0, 8)}${String(i + 1).padStart(2, '0')}`,
    conversations: value(i),
  }));

export const withChats = (body) => ({
  ...body,
  activity: {
    conversations: 218,
    byDay: daysUntilToday(body.monthStart, body.today, (i) => 6 + ((i * 7) % 9)),
    byChannel: [
      { channel: 'Whatsapp', conversations: 142 },
      { channel: 'Instagram', conversations: 48 },
      { channel: 'Web', conversations: 21 },
      { channel: 'Email', conversations: 7 },
    ],
  },
  firstResponse: { medianSeconds: 240, answered: 211, unanswered: 7 },
  closing: { timed: 189, medianSeconds: 10_800, withoutPerson: 82 },
});

/** `conversations/month`, whatever the demo has: a month with conversations. */
export const withActivity = () => {
  const now = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const monthStart = `${now.slice(0, 8)}01`;
  return {
    month: {
      monthStart,
      today: now,
      daysInMonth: new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)), 0)).getUTCDate(),
      conversations: 230,
      markedDown: 4,
      withErrors: 4,
      byDay: daysUntilToday(monthStart, now, (i) => 4 + ((i * 5) % 11)),
    },
  };
};
