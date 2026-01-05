import { useState } from 'react';
import { Type, Music, Palette, FileVideo, FileText, Brain, Layers } from 'lucide-react';
import SubtitleSettings from '@/components/settings/SubtitleSettings';
import BriefCacheSettings from '@/components/settings/BriefCacheSettings';
import AIModelSettings from '@/components/settings/AIModelSettings';
import ProjectPrioritySettings from '@/components/settings/ProjectPrioritySettings';
import { PageHeader } from '@/components/PageHeader';
import { TabNav } from '@/components/TabNav';

type SettingsCategory = 'subtitles' | 'brief' | 'ai' | 'processing' | 'audio' | 'templates' | 'export';

interface CategoryItem {
  id: SettingsCategory;
  label: string;
  icon: React.ReactNode;
  available: boolean;
}

const categories: CategoryItem[] = [
  { id: 'subtitles', label: 'Subtitles', icon: <Type className="h-4 w-4" />, available: true },
  { id: 'brief', label: 'Brief Defaults', icon: <FileText className="h-4 w-4" />, available: true },
  { id: 'ai', label: 'AI', icon: <Brain className="h-4 w-4" />, available: true },
  { id: 'processing', label: 'Processing', icon: <Layers className="h-4 w-4" />, available: true },
  { id: 'audio', label: 'Audio', icon: <Music className="h-4 w-4" />, available: false },
  { id: 'templates', label: 'Templates', icon: <Palette className="h-4 w-4" />, available: false },
  { id: 'export', label: 'Export', icon: <FileVideo className="h-4 w-4" />, available: false },
];

export default function Settings() {
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('subtitles');

  const renderCategoryContent = () => {
    switch (activeCategory) {
      case 'subtitles':
        return <SubtitleSettings />;
      case 'brief':
        return <BriefCacheSettings />;
      case 'ai':
        return <AIModelSettings />;
      case 'processing':
        return <ProjectPrioritySettings />;
      case 'audio':
      case 'templates':
      case 'export':
        return (
          <div className="bg-card rounded-2xl border border-border/50 shadow-md overflow-hidden animate-fade-in">
            <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
              <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center mb-4">
                {categories.find(c => c.id === activeCategory)?.icon}
              </div>
              <h3 className="text-base font-bold mb-1.5">Coming Soon</h3>
              <p className="text-sm text-muted-foreground max-w-[260px] leading-relaxed">
                {activeCategory.charAt(0).toUpperCase() + activeCategory.slice(1)} settings will be available in a future update.
              </p>
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="min-h-dvh bg-background flex flex-col relative overflow-hidden">
      {/* Subtle decorative gradient */}
      <div className="absolute -top-40 -right-40 w-80 h-80 bg-gradient-to-br from-primary/8 to-transparent rounded-full blur-3xl pointer-events-none" />
      
      {/* Header */}
      <PageHeader title="Settings" backTo="/dashboard" />

      {/* Tab Navigation */}
      <TabNav
        tabs={categories.map((cat) => ({
          id: cat.id,
          label: cat.label,
          icon: cat.icon,
          disabled: !cat.available,
        }))}
        activeTab={activeCategory}
        onTabChange={(id) => setActiveCategory(id as SettingsCategory)}
      />

      {/* Main Content */}
      <main className="flex-1 relative">
        <div className="container-mobile py-4 sm:py-5">
          {renderCategoryContent()}
        </div>
      </main>

      <div className="safe-bottom" />
    </div>
  );
}
