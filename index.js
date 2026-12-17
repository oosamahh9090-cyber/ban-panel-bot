require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} = require('discord.js');

// ============ Core Configuration ============
const TOKEN = process.env.DISCORD_TOKEN || 'PUT_BOT_TOKEN_HERE';
const CLIENT_ID = process.env.CLIENT_ID || '1581529565686145177';
const PANEL_CHANNEL_ID = '1556980034265161738';

// Staff role allowed to kick and clear gangs (this role and any role higher in hierarchy)
const MIN_KICK_ROLE_ID = '1554805221417422868';

// القائمة المغلقة الوحيدة المسموحة (10 عصابات فقط)
const STRICT_ALLOWED_ROLES = [
  '217',
  'Seventy Seven',
  'Elite',
  'No Mercy',
  'OTF',
  'LawLess',
  'SixtyEight',
  '44',
  '63 63',
  'Death',
];

// مرادفات إضافية مطابقة للقائمة المحددة فقط
const EXTRA_ALIASES = {
  '217': '217',
  '٢١٧': '217',
  'seventy seven': 'Seventy Seven',
  'seventy — seven': 'Seventy Seven',
  'seventy-seven': 'Seventy Seven',
  '77': 'Seventy Seven',
  '٧٧': 'Seventy Seven',
  'elite': 'Elite',
  'no mercy': 'No Mercy',
  'no — mercy': 'No Mercy',
  'no-mercy': 'No Mercy',
  'otf': 'OTF',
  'lawless': 'LawLess',
  'law less': 'LawLess',
  'sixtyeight': 'SixtyEight',
  'sixty eight': 'SixtyEight',
  '68': 'SixtyEight',
  '٦٨': 'SixtyEight',
  '44': '44',
  '٤٤': '44',
  'forty four': '44',
  '63 63': '63 63',
  '63 — 63': '63 63',
  '63-63': '63 63',
  '٦٣ ٦٣': '63 63',
  'death': 'Death',
  'الديث': 'Death',
  'ديث': 'Death',
};

// Local JSON storage for gang/family members
const DATA_FILE = path.join(__dirname, 'gang_members.json');
if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ members: [] }, null, 2));
}

function readData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { members: [] };
  }
}

function writeData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ============ Safe Member Fetcher (Prevents opcode 8 Rate Limit) ============
async function getMemberSafely(guild, userId) {
  const cached = guild.members.cache.get(userId);
  if (cached) return cached;
  try {
    return await guild.members.fetch({ user: userId, force: false });
  } catch (err) {
    if (err?.code === 10007) return null; // Unknown Member
    if (err?.name === 'GatewayRateLimitError') {
      throw new Error('RATE_LIMIT');
    }
    throw err;
  }
}

// ============ Strict Role Matching Engine ============
function normalizeText(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[—–\-_]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAllGangsKeyword(input) {
  const t = normalizeText(input);
  return [
    'كل العصابات',
    'جميع العصابات',
    'كل عصابه',
    'كل الرولات',
    'all gangs',
    'all gang',
    'all',
  ].includes(t);
}

function resolveAllowedLabel(inputName) {
  const target = normalizeText(inputName);
  if (!target) return null;

  for (const [alias, canonical] of Object.entries(EXTRA_ALIASES)) {
    if (normalizeText(alias) === target) {
      return canonical;
    }
  }

  const normalizedList = STRICT_ALLOWED_ROLES.map((label) => ({
    label,
    norm: normalizeText(label),
  }));

  const exact = normalizedList.find((item) => item.norm === target);
  if (exact) return exact.label;

  const partial = normalizedList.find((item) => {
    const itemWords = item.norm.split(' ');
    const targetWords = target.split(' ');
    return targetWords.every((w) => itemWords.includes(w)) || item.norm.includes(target);
  });

  return partial ? partial.label : null;
}

async function findDiscordRoleForLabel(guild, label, rolesCache) {
  const normLabel = normalizeText(label);
  const candidates = [...rolesCache.values()].filter(
    (r) => r && !r.managed && r.id !== guild.id
  );

  let matched = candidates.find((r) => normalizeText(r.name) === normLabel);
  if (!matched) {
    matched = candidates.find((r) => normalizeText(r.name).includes(normLabel));
  }
  return matched || null;
}

async function resolveStrictTargets(guild, roleInputName) {
  if (!guild) {
    return { ok: false, reason: 'Server not found.' };
  }

  const rolesCache =
    guild.roles.cache.size > 1 ? guild.roles.cache : await guild.roles.fetch();

  if (isAllGangsKeyword(roleInputName)) {
    const resolved = [];
    for (const label of STRICT_ALLOWED_ROLES) {
      const role = await findDiscordRoleForLabel(guild, label, rolesCache);
      if (role) resolved.push(role);
    }

    if (!resolved.length) {
      return {
        ok: false,
        reason: 'None of the allowed Gang or Family roles exist in this server yet.',
      };
    }

    return { ok: true, isAll: true, roles: resolved };
  }

  const allowedLabel = resolveAllowedLabel(roleInputName);
  if (!allowedLabel) {
    return {
      ok: false,
      reason: `Blocked: "${roleInputName}" is not in the allowed list. Any other role is strictly forbidden.`,
    };
  }

  const role = await findDiscordRoleForLabel(guild, allowedLabel, rolesCache);
  if (!role) {
    return {
      ok: false,
      reason: `"${allowedLabel}" is allowed, but no matching role exists in this server.`,
    };
  }

  return { ok: true, isAll: false, roles: [role] };
}

function hasKickRoleOrHigher(interaction) {
  const guild = interaction.guild;
  const member = interaction.member;
  if (!guild || !member?.roles?.cache) return false;

  const minRole = guild.roles.cache.get(MIN_KICK_ROLE_ID);
  if (!minRole) return false;

  return member.roles.cache.some((role) => role.position >= minRole.position);
}

async function assignStrictRoles(guild, userId, roleInputName) {
  const lookup = await resolveStrictTargets(guild, roleInputName);
  if (!lookup.ok) {
    return { ok: false, reason: lookup.reason };
  }

  let member;
  try {
    member = await getMemberSafely(guild, userId);
  } catch (err) {
    if (err.message === 'RATE_LIMIT') {
      return { ok: false, reason: 'Discord rate limit hit — please wait 15 seconds and try again.' };
    }
    throw err;
  }

  if (!member) return { ok: false, reason: 'Member not found in this server.' };

  const botMember = guild.members.me;
  if (!botMember) return { ok: false, reason: 'Bot member not found in this server.' };

  const applied = [];
  const failed = [];

  for (const role of lookup.roles) {
    if (botMember.roles.highest.position <= role.position) {
      failed.push(`${role.name} (bot role below this role)`);
      continue;
    }
    try {
      await member.roles.add(role, `Assigned ${role.name} via Hard Gangs Console`);
      applied.push(role);
    } catch (err) {
      console.error(`Failed adding role ${role.name} (${role.id}):`, err?.message || err);
      failed.push(`${role.name} (Manage Roles / Wicks block)`);
    }
  }

  if (!applied.length) {
    return {
      ok: false,
      reason: `Failed on allowed role(s): ${failed.join(' | ')}`,
    };
  }

  return { ok: true, isAll: lookup.isAll, applied, failed };
}

async function removeStrictRoles(guild, userId, roleInputName) {
  const lookup = await resolveStrictTargets(guild, roleInputName);
  if (!lookup.ok) {
    return { ok: false, reason: lookup.reason };
  }

  let member;
  try {
    member = await getMemberSafely(guild, userId);
  } catch (err) {
    if (err.message === 'RATE_LIMIT') {
      return { ok: false, reason: 'Discord rate limit hit — please wait 15 seconds and try again.' };
    }
    throw err;
  }

  if (!member) return { ok: false, reason: 'Member not found in this server.' };

  const botMember = guild.members.me;
  if (!botMember) return { ok: false, reason: 'Bot member not found in this server.' };

  const heldTargets = lookup.roles.filter((r) => member.roles.cache.has(r.id));
  if (!heldTargets.length) {
    return {
      ok: false,
      reason: lookup.isAll
        ? 'Member does not hold any allowed roles.'
        : `Member does not hold "${lookup.roles[0].name}".`,
    };
  }

  const removed = [];
  const failed = [];

  for (const role of heldTargets) {
    if (botMember.roles.highest.position <= role.position) {
      failed.push(`${role.name} (bot role below this role)`);
      continue;
    }
    try {
      await member.roles.remove(role, `Removed ${role.name} via Hard Gangs Console`);
      removed.push(role);
    } catch (err) {
      console.error(`Failed removing role ${role.name} (${role.id}):`, err?.message || err);
      failed.push(`${role.name} (Manage Roles / Wicks block)`);
    }
  }

  if (!removed.length) {
    return {
      ok: false,
      reason: `Failed removing held role(s): ${failed.join(' | ')}`,
    };
  }

  return { ok: true, isAll: lookup.isAll, removed, failed };
}

async function clearStrictMembers(guild, roleInputName) {
  const lookup = await resolveStrictTargets(guild, roleInputName);
  if (!lookup.ok) {
    return { ok: false, reason: lookup.reason };
  }

  const botMember = guild.members.me;
  if (!botMember) return { ok: false, reason: 'Bot member not found in this server.' };

  const allMembers = guild.members.cache;
  let clearedCount = 0;
  let failedCount = 0;
  const clearedRoleIds = new Set();

  for (const role of lookup.roles) {
    if (botMember.roles.highest.position <= role.position) {
      failedCount++;
      continue;
    }

    const holders = allMembers.filter((m) => m.roles.cache.has(role.id));
    for (const [, member] of holders) {
      try {
        await member.roles.remove(role, `Cleared ${role.name} via Hard Gangs Console`);
        clearedCount++;
        clearedRoleIds.add(role.id);
      } catch (err) {
        console.error(`Failed clearing role ${role.name} from ${member.id}:`, err?.message || err);
        failedCount++;
      }
    }
  }

  const data = readData();
  data.members = data.members.filter((entry) => !clearedRoleIds.has(entry.roleId));
  writeData(data);

  return {
    ok: true,
    isAll: lookup.isAll,
    roles: lookup.roles,
    clearedCount,
    failedCount,
  };
}

// ============ Designer UI Builder ============
function buildGangPanel() {
  const embed = new EmbedBuilder()
    .setColor(0x1e1f22)
    .setAuthor({ name: 'HARD GANGS // OPERATIONS SUITE' })
    .setTitle('Gang & Family Management Console')
    .setDescription(
      'Strictly locked to **approved Gang & Family roles only**.\n\n' +
        '**`Add Member`**  Assign an approved role or **`كل العصابات`**\n' +
        '**`Remove Role`**  Remove an approved role from a member\n' +
        '**`Clear Gang`**  Strip role from all members *(Command only)*\n' +
        '**`Kick`**  Remove member from server *(Command only)*'
    )
    .setFooter({ text: 'Hard Gangs System • Approved Roles Only' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('add_member')
      .setLabel('Add Member')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('remove_role')
      .setLabel('Remove Role')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('clear_gang')
      .setLabel('Clear Gang')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('kick_member')
      .setLabel('Kick')
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [embed], components: [row] };
}

// ============ Client Setup ============
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once('clientReady', async () => {
  console.log(`✅ Bot online as: ${client.user.tag}`);

  const commands = [
    new SlashCommandBuilder()
      .setName('panel')
      .setDescription('Deploy the Hard Gangs management console')
      .toJSON(),
  ];

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
    console.log('✅ Registered /panel command');
  } catch (err) {
    console.error('❌ Failed to register /panel:', err);
  }
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;
  if (message.content.trim() === '!لوحة' || message.content.trim().toLowerCase() === '!panel') {
    await message.channel.send(buildGangPanel());
  }
});

// ============ Interaction Handler ============
client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'panel') {
      await interaction.reply({
        content: '✨ Console deployed.',
        flags: MessageFlags.Ephemeral,
      });
      const targetChannel =
        interaction.guild.channels.cache.get(PANEL_CHANNEL_ID) || interaction.channel;
      await targetChannel.send(buildGangPanel());
      return;
    }

    if (interaction.isButton()) {
      const id = interaction.customId;

      if (id === 'add_member') {
        const modal = new ModalBuilder()
          .setCustomId('add_member_modal')
          .setTitle('Add Member • Approved Roles');

        const userIdInput = new TextInputBuilder()
          .setCustomId('target_user_id')
          .setLabel('User ID')
          .setPlaceholder('Paste member User ID')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const gangNameInput = new TextInputBuilder()
          .setCustomId('gang_name')
          .setLabel('Gang / Family Name')
          .setPlaceholder('e.g. 217, OTF, Death, or 44')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(
          new ActionRowBuilder().addComponents(userIdInput),
          new ActionRowBuilder().addComponents(gangNameInput)
        );

        return await interaction.showModal(modal);
      }

      if (id === 'remove_role') {
        const modal = new ModalBuilder()
          .setCustomId('remove_role_modal')
          .setTitle('Remove Role • Approved Roles');

        const userIdInput = new TextInputBuilder()
          .setCustomId('target_user_id')
          .setLabel('User ID')
          .setPlaceholder('Paste member User ID')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const gangNameInput = new TextInputBuilder()
          .setCustomId('gang_name')
          .setLabel('Gang / Family Name')
          .setPlaceholder('e.g. 217, OTF, Death, or 44')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(
          new ActionRowBuilder().addComponents(userIdInput),
          new ActionRowBuilder().addComponents(gangNameInput)
        );

        return await interaction.showModal(modal);
      }

      if (id === 'clear_gang') {
        if (!hasKickRoleOrHigher(interaction)) {
          return await interaction.reply({
            content: '🔒 Restricted action — requires authorized command rank or higher.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const modal = new ModalBuilder()
          .setCustomId('clear_gang_modal')
          .setTitle('Clear Role • Approved Roles');

        const gangNameInput = new TextInputBuilder()
          .setCustomId('gang_name')
          .setLabel('Gang / Family Name')
          .setPlaceholder('e.g. 217, OTF, Death, or 44')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(gangNameInput));
        return await interaction.showModal(modal);
      }

      if (id === 'kick_member') {
        if (!hasKickRoleOrHigher(interaction)) {
          return await interaction.reply({
            content: '🔒 Restricted action — requires authorized command rank or higher.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const modal = new ModalBuilder()
          .setCustomId('kick_member_modal')
          .setTitle('Kick Member • Command');

        const userIdInput = new TextInputBuilder()
          .setCustomId('target_user_id')
          .setLabel('User ID')
          .setPlaceholder('Paste member User ID')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const reasonInput = new TextInputBuilder()
          .setCustomId('kick_reason')
          .setLabel('Kick Reason')
          .setPlaceholder('Optional reason')
          .setStyle(TextInputStyle.Short)
          .setRequired(false);

        modal.addComponents(
          new ActionRowBuilder().addComponents(userIdInput),
          new ActionRowBuilder().addComponents(reasonInput)
        );

        return await interaction.showModal(modal);
      }
    }

    if (interaction.isModalSubmit()) {
      const modalId = interaction.customId;

      if (modalId === 'add_member_modal') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const targetId = interaction.fields.getTextInputValue('target_user_id').trim();
        const gangNameInput = interaction.fields.getTextInputValue('gang_name').trim();

        const roleRes = await assignStrictRoles(interaction.guild, targetId, gangNameInput);
        if (!roleRes.ok) {
          return await interaction.editReply({
            content: `⚠️ ${roleRes.reason}`,
          });
        }

        const data = readData();
        for (const role of roleRes.applied) {
          data.members.push({
            id: targetId,
            gang: role.name,
            roleId: role.id,
            addedBy: interaction.user.id,
            addedAt: new Date().toISOString(),
          });
        }
        writeData(data);

        const skippedNote = roleRes.failed?.length
          ? ` *(Skipped: ${roleRes.failed.join(', ')})*`
          : '';

        const summary = roleRes.isAll
          ? `Assigned **${roleRes.applied.length}** approved role(s) to <@${targetId}>.`
          : `Assigned **${roleRes.applied[0].name}** to <@${targetId}> immediately.`;

        return await interaction.editReply({
          content: `✅ ${summary}${skippedNote}`,
        });
      }

      if (modalId === 'remove_role_modal') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const targetId = interaction.fields.getTextInputValue('target_user_id').trim();
        const gangNameInput = interaction.fields.getTextInputValue('gang_name').trim();

        const res = await removeStrictRoles(interaction.guild, targetId, gangNameInput);
        if (!res.ok) {
          return await interaction.editReply({
            content: `⚠️ ${res.reason}`,
          });
        }

        const skippedNote = res.failed?.length
          ? ` *(Skipped: ${res.failed.join(', ')})*`
          : '';

        const summary = res.isAll
          ? `Removed **${res.removed.length}** approved role(s) from <@${targetId}>.`
          : `Removed **${res.removed[0].name}** role from <@${targetId}>.`;

        return await interaction.editReply({
          content: `✅ ${summary}${skippedNote}`,
        });
      }

      if (modalId === 'clear_gang_modal') {
        if (!hasKickRoleOrHigher(interaction)) {
          return await interaction.reply({
            content: '🔒 Restricted action — requires authorized command rank or higher.',
            flags: MessageFlags.Ephemeral,
          });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const gangNameInput = interaction.fields.getTextInputValue('gang_name').trim();
        const res = await clearStrictMembers(interaction.guild, gangNameInput);

        if (!res.ok) {
          return await interaction.editReply({
            content: `⚠️ ${res.reason}`,
          });
        }

        const extraNote =
          res.failedCount > 0
            ? ` (${res.failedCount} skipped — check bot role hierarchy / Wicks)`
            : '';

        const targetLabel = res.isAll ? 'all approved roles' : `**${res.roles[0].name}**`;

        return await interaction.editReply({
          content: `✅ Cleared ${targetLabel} across **${res.clearedCount}** member assignment(s)${extraNote}.`,
        });
      }

      if (modalId === 'kick_member_modal') {
        if (!hasKickRoleOrHigher(interaction)) {
          return await interaction.reply({
            content: '🔒 Restricted action — requires authorized command rank or higher.',
            flags: MessageFlags.Ephemeral,
          });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const targetId = interaction.fields.getTextInputValue('target_user_id').trim();
        const reason =
          interaction.fields.getTextInputValue('kick_reason').trim() ||
          'Removed via Hard Gangs Console';

        let member;
        try {
          member = await getMemberSafely(interaction.guild, targetId);
        } catch (err) {
          if (err.message === 'RATE_LIMIT') {
            return await interaction.editReply({
              content: '⚠️ Discord rate limit hit — please wait 15 seconds and try again.',
            });
          }
          throw err;
        }

        if (!member) {
          return await interaction.editReply({
            content: '⚠️ Member not found in this server.',
          });
        }

        if (!member.kickable) {
          return await interaction.editReply({
            content:
              '⚠️ Cannot kick member — check bot role hierarchy, Kick Members permission, and Wicks bypass.',
          });
        }

        await member.kick(reason);
        return await interaction.editReply({
          content: `✅ Kicked <@${targetId}> (${targetId}) — ${reason}`,
        });
      }
    }
  } catch (err) {
    console.error('❌ Error in interactionCreate:', err);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction
        .reply({
          content: '⚠️ Something went wrong while processing your request.',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
    }
  }
});

client.login(TOKEN);
