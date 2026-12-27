/** Original GamePilot pilot portrait used when WebGL or Live2D is unavailable. */

function Eye() {
  return (
    <g>
      <path d="M-14 1C-10-14 10-13 13 0C14 15-12 16-14 1Z" fill="#fffaf4" />
      <ellipse cy="1" rx="10" ry="11.5" fill="#192338" />
      <path d="M-8 3Q0 11 8 3A8 8 0 0 1-8 3" fill="#438fa3" />
      <circle cy="1" r="6" fill="#0f1425" />
      <circle cx="-4" cy="-4" r="3.1" fill="#fff" />
      <circle cx="4.5" cy="4.5" r="1.4" fill="#deffff" />
      <path d="M-18-8Q-14-6-11-8C-4-15 12-11 14 0C10-9-8-11-14 1Z" fill="#232133" />
    </g>
  );
}

export function PilotPortraitSvg() {
  return (
    <svg viewBox="0 0 200 200" aria-hidden="true" focusable="false" className="ai-live-avatar__fallback">
      <circle cx="100" cy="100" r="100" fill="#c4e6ef" />
      <circle cx="83" cy="73" r="90" fill="#ebf8fb" />
      {/* Hair behind the shoulders and headset band. */}
      <path
        fill="#151e31"
        d="M100 22C58 22 32 56 32 102C32 134 39 151 28 165Q43 178 67 173L63 178H136L133 173Q156 178 172 165C160 151 168 131 168 101C168 55 144 22 100 22Z"
      />
      <path d="M31 105C25-7 175-7 169 105" fill="none" stroke="#45637c" strokeWidth="9" />
      <path d="M31 105C25-8 175-8 169 105" fill="none" stroke="#f9ffff" strokeWidth="5" />
      {/* Flight jacket and collar. */}
      <path d="M37 204Q43 175 88 168H112Q157 175 163 204" fill="#2e405b" />
      <path d="M77 170L69 175L80 202H120L131 175L123 170" fill="#151e31" />
      <path d="M87 149V169L77 174Q100 201 123 174L113 169V149" fill="#ffdbc1" />
      <path d="M87 161V171Q102 174 113 165V156" fill="#eda889" />
      <path d="M66 174L78 164L94 190L83 188L82 176L74 181ZM134 174L122 164L106 190L117 188L118 176L126 181Z" fill="#72e2ed" />
      <path d="M96 188H104V200H96Z" fill="#e6f5ff" />
      {/* Face. */}
      <path
        d="M100 43C61 43 42 72 46 111C48 145 79 164 100 164S152 145 154 111C158 72 139 43 100 43Z"
        fill="#f5b59d"
      />
      <path d="M51 121Q50 104 57 93Q84 88 109 64Q121 86 145 94Q150 112 148 125C141 149 114 164 100 164C82 164 55 146 51 121" fill="#ffdfc9" />
      <g fill="#fa9f93" opacity=".55">
        <ellipse cx="63" cy="130" rx="9" ry="4" />
        <ellipse cx="137" cy="130" rx="9" ry="4" />
      </g>
      <path d="M62 97Q73 90 83 96M117 96Q128 90 138 97" stroke="#583e3f" strokeWidth="2.8" strokeLinecap="round" fill="none" />
      <g className="pilot-eyes">
        <g transform="translate(73 114)"><Eye /></g>
        <g transform="translate(127 114) scale(-1 1)"><Eye /></g>
      </g>
      <path className="pilot-blink" d="M62 117Q73 112 84 117M116 117Q127 112 138 117" fill="none" stroke="#232133" strokeWidth="3.5" strokeLinecap="round" />
      <path d="M98 129Q100 131 102 129" stroke="#df9179" strokeWidth="2" strokeLinecap="round" fill="none" />
      <path d="M92 140Q100 147 108 140" stroke="#a44949" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <g className="pilot-speaking">
        <path d="M91 140Q100 137 109 140C109 153 91 153 91 140" fill="#843e4c" />
        <path d="M94 147Q100 142 106 147Q100 153 94 147" fill="#f78587" />
      </g>
      {/* Side-swept fringe, with a small arrow-shaped slide. */}
      <path
        fill="#25324a"
        d="M41 112C23 61 62 15 111 26C144 23 176 69 158 119L146 144Q151 112 146 90Q121 82 110 58Q97 83 75 86L83 78Q71 87 55 91Q46 119 58 151Q39 135 41 112Z"
      />
      <path d="M45 83Q56 32 103 32Q65 41 60 62Q80 43 98 43Q77 52 62 73L65 65Z" fill="#405371" />
      <path d="M114 33Q142 38 153 74L144 63L147 74Q138 61 120 49L131 52Z" fill="#405371" />
      <path d="M52 90Q83 77 108 48Q101 73 75 86L83 78Q68 90 52 90M110 47Q125 72 150 88Q118 78 110 47" fill="#1b263d" />
      <path d="M129 77L139 67M135 67H139V71M135 81L144 72" stroke="#77effc" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      {/* Headphones and boom microphone. */}
      {[false, true].map((right) => (
        <g key={String(right)} transform={right ? 'translate(200 0) scale(-1 1)' : undefined}>
          <rect x="23" y="92" width="22" height="48" rx="11" fill="#172133" />
          <rect x="21" y="96" width="16" height="40" rx="8" fill="#83a6c3" />
          <rect x="21" y="96" width="13" height="36" rx="6.5" fill="#f9ffff" />
          <rect x="24" y="105" width="5" height="18" rx="2.5" fill="#4bbfcc" />
        </g>
      ))}
      <path d="M32 130Q34 153 74 150" fill="none" stroke="#405371" strokeWidth="4" />
      <rect x="66" y="145" width="17" height="10" rx="5" fill="#172133" />
      <circle cx="78" cy="150" r="2" fill="#17defe" />
    </svg>
  );
}
