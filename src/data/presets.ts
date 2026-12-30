import type { WalkthroughRoadmap } from '../types/roadmap';

export const PRESET_ROADMAPS: WalkthroughRoadmap[] = [
  {
    id: 'preset-ashen-ruins-100',
    game_title: 'Chronicles of the Ashen Crown',
    region_or_chapter: 'Chapter II — Twilight Aqueduct & Sunken Reliquary (100% Route)',
    overview:
      'Complete 100% sweep of the Twilight Aqueduct before triggering the Bellfry Warden boss. Two NPC questlines and one Golden Sapling seed permanently lock out if you ring the Reliquary Bell first.',
    completion_tips: [
      'Grab the Golden Sapling Seed by the western stone archway BEFORE descending the hidden cellar stairs.',
      'Exhaust Scholar Orin’s dialogue twice in the cellar—entering the Aqueduct Bridge first causes him to vanish.',
      'Break the cracked masonry behind the third viaduct pillar for the Moonlit Signet achievement.',
    ],
    source_type: 'preset',
    milestones: [
      {
        id: 'm-01',
        timestamp_sec: 18,
        timestamp_label: '00:18',
        title: 'Golden Sapling Seed #4 (Flask Upgrade)',
        category: 'collectible',
        is_missable: false,
        location: 'Western Mossy Archway Plaza',
        visual_cues:
          'Glowing golden sapling tree illuminated under a ruined stone archway on the left side of the cobblestone courtyard at twilight.',
        action_steps:
          'Walk left toward the crumbling ivy-covered archway and interact with the glowing golden sapling at its base to collect Golden Seed #4.',
        status: 'completed',
        completed_note: 'Verified at courtyard entry',
      },
      {
        id: 'm-02',
        timestamp_sec: 54,
        timestamp_label: '00:54',
        title: 'Scholar Orin’s Cipher Request (Side Quest Start)',
        category: 'missable',
        is_missable: true,
        point_of_no_return_warning:
          'MISSABLE: Crossing the Northeast Viaduct Bridge before speaking to Orin permanently fails the Sunken Cipher questline and locks out the Astral Astrolabe trophy.',
        location: 'Hidden Cellar Staircase (East Pillars)',
        visual_cues:
          'Recessed stone staircase descending underground on the right side of the courtyard beneath a sloped stone roof and tall fluted pillar.',
        action_steps:
          'Before heading northeast toward the bridge, descend the recessed stone staircase on the right and exhaust Scholar Orin’s dialogue until he hands you the Brass Rubbing Kit.',
        status: 'in_progress',
      },
      {
        id: 'm-03',
        timestamp_sec: 112,
        timestamp_label: '01:52',
        title: 'Illusory Wall — Moonlit Signet Ring',
        category: 'secret',
        is_missable: false,
        location: 'Lower Cellar Vault North Alcove',
        visual_cues:
          'Discolored dry mortar wall flanked by two unlit iron sconces at the back of the underground cellar.',
        action_steps:
          'Strike or roll into the dry masonry wall between the two unlit iron sconces to reveal the hidden reliquary chest containing the Moonlit Signet.',
        status: 'pending',
      },
      {
        id: 'm-04',
        timestamp_sec: 175,
        timestamp_label: '02:55',
        title: 'Rubbing of the First Aqueduct Stele',
        category: 'side_quest',
        is_missable: true,
        point_of_no_return_warning:
          'MISSABLE: Must be transcribed with Orin’s Brass Rubbing Kit prior to ringing the Reliquary Bell.',
        location: 'Northeast Broken Aqueduct Overlook',
        visual_cues:
          'Multi-tiered stone Roman-style viaduct arches spanning across a misty valley under a purple-dusk sky, compass pointing NE.',
        action_steps:
          'At the first broken archway overlooking the misty ravine, inspect the weathered obelisk on the parapet and select "Use Brass Rubbing Kit".',
        status: 'pending',
      },
      {
        id: 'm-05',
        timestamp_sec: 248,
        timestamp_label: '04:08',
        title: 'No-Hit Parry Achievement: Bellfry Sentinel',
        category: 'achievement',
        is_missable: false,
        location: 'Aqueduct Gatehouse Courtyard',
        visual_cues:
          'Heavy bronze double doors with a halberd-wielding armored sentinel patrolling in front of a hanging bell.',
        action_steps:
          'Deflect the Sentinel’s overhead slam twice to stagger him before he reaches the alarm rope; unlocks the "Silent Watch" achievement.',
        status: 'pending',
      },
      {
        id: 'm-06',
        timestamp_sec: 315,
        timestamp_label: '05:15',
        title: 'Deliver Stele Rubbing & Unlock Sunken Reliquary',
        category: 'main_quest',
        is_missable: false,
        location: 'Gatehouse Sanctum Altar',
        visual_cues:
          'Circular stone dais with three brazier pedestals inside the high-ceilinged gatehouse.',
        action_steps:
          'Return the completed Stele Rubbing to Scholar Orin by the Sanctum brazier to receive the Reliquary Seal, then unseal the main sanctum lift.',
        status: 'pending',
      },
    ],
    analyzed_at: new Date().toISOString(),
  },
  {
    id: 'preset-elden-limgrave',
    game_title: 'Elden Ring',
    region_or_chapter: 'Stormhill to Stormveil Castle Pre-Margit 100% Checklist',
    overview:
      'Essential side quests, Golden Seeds, Sacred Tears, and NPC encounters in West Limgrave and Stormhill to complete before advancing deep into Stormveil Castle.',
    completion_tips: [
      'Talk to Roderika at Stormhill Shack 3 times for the Sitting Sideways gesture and Spirit Jellyfish Ashes before picking up Chrysalids’ Memento.',
      'Meet Alexander the Iron Fist stuck in the cliffside north of Agheel Lake before triggering the Radahn Festival.',
      'Visit Third Church of Marika early for the Flask of Wondrous Physick and Sacred Tear.',
    ],
    source_type: 'preset',
    milestones: [
      {
        id: 'm-01',
        timestamp_sec: 30,
        timestamp_label: '00:30',
        title: 'Stormhill Shack Golden Seed & Roderika Quest',
        category: 'missable',
        is_missable: true,
        point_of_no_return_warning:
          'MISSABLE GESTURE: Entering Stormveil and causing Roderika to relocate automatically to Roundtable Hold skips her initial "Sitting Sideways" dialogue reward.',
        location: 'Stormhill Shack Site of Grace',
        visual_cues:
          'Wooden ruined shack beside a glowing Golden Seed sapling on a windy grassy hill leading toward Stormveil Castle.',
        action_steps:
          'Pick up the Golden Seed under the glowing sapling outside the shack, then speak to the red-hooded woman inside three times until she gifts the Spirit Jellyfish Ashes.',
        status: 'pending',
      },
      {
        id: 'm-02',
        timestamp_sec: 95,
        timestamp_label: '01:35',
        title: 'Knight Bernahl & Ashes of War Merchant',
        category: 'side_quest',
        is_missable: false,
        location: 'Warmaster’s Shack (East Stormhill)',
        visual_cues:
          'Timber shack in pine woods east of Stormhill Shack with an armored knight seated inside during daytime (Bell Bearing Hunter spawns here at night!).',
        action_steps:
          'Follow the dirt road east from Stormhill Shack during daytime and speak to Knight Bernahl to unlock early-game Ashes of War.',
        status: 'pending',
      },
      {
        id: 'm-03',
        timestamp_sec: 162,
        timestamp_label: '02:42',
        title: 'Free Iron Fist Alexander ("Strength!" Gesture)',
        category: 'missable',
        is_missable: true,
        point_of_no_return_warning:
          'MISSABLE ENCOUNTER: Progressing to Altus Plateau / Redmane Festival skips Alexander’s Stormhill cliff rescue and Triumphant Delight reward.',
        location: 'Saintsbridge Cliff Overlook',
        visual_cues:
          'Giant living ceramic warrior jar wedged in the dirt on a grassy ridge above Saintsbridge calling out for help.',
        action_steps:
          'Stand behind Alexander and hit him with two fully charged heavy attacks to pop him free and earn the Triumphant Delight gesture.',
        status: 'pending',
      },
      {
        id: 'm-04',
        timestamp_sec: 230,
        timestamp_label: '03:50',
        title: 'Deathroot #1 — Tibia Mariner & D, Hunter of the Dead',
        category: 'collectible',
        is_missable: false,
        location: 'Summonwater Village Ruins',
        visual_cues:
          'Flooded stone ruins with a spectral boatman blowing a horn and summoning skeletal militiamen.',
        action_steps:
          'Speak to D west of the village outskirts first, then defeat the Tibia Mariner in the flooded ruins for Deathroot #1 and Skeletal Militiaman Ashes.',
        status: 'pending',
      },
    ],
    analyzed_at: new Date().toISOString(),
  },
];
