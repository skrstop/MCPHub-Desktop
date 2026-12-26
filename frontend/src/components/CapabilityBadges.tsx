import React from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, BookOpen, Radio } from 'lucide-react';
import type { MarketServerCapability } from '@/types';

/** #2035：能力 → 图标/标签映射（加能力 = 表加行）。 */
const CAPABILITY_META: Record<
  MarketServerCapability,
  { icon: React.ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' }>; labelKey: string }
> = {
  apps: { icon: AppWindow, labelKey: 'server.mcpAppLabel' },
  skills: { icon: BookOpen, labelKey: 'server.skillsCapability' },
  events: { icon: Radio, labelKey: 'server.eventsCapability' },
};

interface CapabilityBadgesProps {
  capabilities?: MarketServerCapability[];
  /** icon：紧凑图标徽标（卡片）；label：图标+文字（详情页）。 */
  variant?: 'icon' | 'label';
}

/**
 * #2035：Market 能力徽标（apps/skills/events）。无能力声明时不渲染。
 */
const CapabilityBadges: React.FC<CapabilityBadgesProps> = ({ capabilities, variant = 'icon' }) => {
  const { t } = useTranslation();
  if (!capabilities || capabilities.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 flex-shrink-0" data-testid="capability-badges">
      {capabilities.map((cap) => {
        const meta = CAPABILITY_META[cap];
        if (!meta) return null;
        const Icon = meta.icon;
        const label = t(meta.labelKey);
        if (variant === 'label') {
          return (
            <span
              key={cap}
              className="hub-tag inline-flex items-center gap-1"
              style={{ padding: '1px 6px' }}
              title={label}
            >
              <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
              {label}
            </span>
          );
        }
        return (
          <span
            key={cap}
            className="hub-tag flex-shrink-0"
            style={{ padding: '1px 5px' }}
            title={label}
            role="img"
            aria-label={label}
          >
            <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
          </span>
        );
      })}
    </span>
  );
};

export default CapabilityBadges;
