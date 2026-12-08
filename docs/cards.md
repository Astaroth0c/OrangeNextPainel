# Announcement Cards and Renewal Cards (beta)

Both show a picture over the live channel for a few seconds, then the channel comes back live. The picture is
drawn by the streaming server from text (Go fonts, accents included): there is no FFmpeg and no transcoding of
the channel. The picture is encoded once per card and channel size, then only the video packets of the viewers
concerned are swapped; the sound goes on. MPEG-TS and HLS (also the HLS of DASH channels), on the main server and
on every load balancer. H.264 channels only.

## Announcement Cards

Top bar > **Cards** (admin, permission "Announcement Cards").

1. Write a title and a message, choose a style (Night, Notice, Light) and the seconds on screen (5 to 60).
2. Choose who gets it: chosen lines (every device of the line), the clients of chosen resellers (their
   sub-resellers included) or everyone; only live channels, or some channels / categories.
3. **Who gets it now** counts the viewers watching now (only current viewers get a card), **Send card** sends it.

MAG boxes watching a film or a series get the text as a box message ("MAG boxes on films / series"). Other apps
playing a film or a series are not reached: a server cannot pause and resume them.

**Exclusions**: apps by user agent (part of the name, any case) and restreamer lines are left out when you send to
everyone or to the clients of a reseller. Lines chosen by name always get it.

**Sent cards** keeps the last 5, with their picture and **Status** (shown, back to the channel, not possible and
why). A card's picture leaves the streaming servers once its viewers had their time; older cards leave the database.

## Renewal Cards

Settings > Status videos > **Subscription expiring soon** shows the server's message once a day, during the last
days of a subscription (MPEG-TS). With a renewal card, the clients concerned get that card over their channel
instead (MPEG-TS and HLS), with the same days and once a day per line. Trials and restreamer lines never get it.

- **Resellers**: Reseller > **Renewal Card**. A sub-reseller without his own card leaves his clients the server's message.
- **Admin**: Cards > Renewal cards > **My renewal card**, for the clients without a reseller (shown as soon as it is saved).

The card holds what its owner writes: title, message, style, seconds on screen, a logo (PNG or JPG, 1 MB at most),
up to 8 contacts (website, phone, WhatsApp, Telegram, Facebook, Messenger, Instagram, TikTok, email or anything
else) with the name shown for each, a QR code to one contact, and the days left in English, French, Spanish,
Portuguese or German (or not shown). The page shows the card as the streaming server draws it.

### Approval

Cards > Renewal cards > **Approve each change of a reseller's card** (on by default):

- each change of a reseller's card waits for the admin; meanwhile his clients see his last approved card, or the
  server's message if none was approved yet;
- the top bar shows how many cards wait; the admin sees the card shown now and the one waiting;
- **Approve**, or **Reject** with a reason the reseller reads on his page until his next change;
- the admin can turn any reseller's card off (his clients get the server's message);
- turning approval off shows the changes waiting at once.

### Made ahead

When a card is published, every streaming server makes it for each day left (for example 7 days to 1 day) in
full HD and HD, and in the other sizes its channels showed cards in during the week: a viewer gets a picture
already made. About 1.7 MB of memory and 2 seconds of one core per card on each server, once; a card turned off or
changed leaves the memory.
