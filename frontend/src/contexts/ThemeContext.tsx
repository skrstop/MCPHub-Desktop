import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';

type Theme = 'light' | 'dark' | 'system';

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  resolvedTheme: 'light' | 'dark'; // The actual theme used after resolving system preference
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Get theme from localStorage or default to 'system'
  const [theme, setTheme] = useState<Theme>(() => {
    const savedTheme = localStorage.getItem('theme') as Theme;
    return savedTheme || 'system';
  });
  
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>('light');

  // Function to set theme and save to localStorage
  const handleSetTheme = (newTheme: Theme) => {
    setTheme(newTheme);
    localStorage.setItem('theme', newTheme);
    // 多用户体系：主题偏好同步到 user_configs（按用户隔离；失败静默——
    // localStorage 已兜底，后端不可达不影响本地体验）。
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const current = await invoke<Record<string, unknown>>('get_user_config', {});
        await invoke('set_user_config', {
          config: { ...current, theme: newTheme },
        });
      } catch {
        /* 未登录/后端不可达：仅本地保存 */
      }
    })();
  };

  // 登录后从 user_configs 恢复该用户的主题偏好（覆盖 localStorage 默认）。
  useEffect(() => {
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const cfg = await invoke<Record<string, unknown>>('get_user_config', {});
        const saved = cfg?.theme;
        if (saved === 'light' || saved === 'dark' || saved === 'system') {
          setTheme(saved);
          localStorage.setItem('theme', saved);
        }
      } catch {
        /* 未登录/后端不可达：保持 localStorage */
      }
    })();
  }, []);

  // Effect to handle system theme changes and apply theme to document
  useEffect(() => {
    const updateTheme = () => {
      const root = window.document.documentElement;
      const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      
      // Determine which theme to use
      const themeToApply = theme === 'system' ? systemTheme : theme;
      setResolvedTheme(themeToApply as 'light' | 'dark');
      
      // Apply or remove dark class based on theme
      if (themeToApply === 'dark') {
        console.log('Applying dark mode to HTML root element'); // 添加日志
        root.classList.add('dark');
      } else {
        console.log('Removing dark mode from HTML root element'); // 添加日志
        root.classList.remove('dark');
      }
    };

    // Set up listeners for system theme changes
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', updateTheme);
    
    // Initial theme setup
    updateTheme();

    // Cleanup
    return () => {
      mediaQuery.removeEventListener('change', updateTheme);
    };
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, setTheme: handleSetTheme, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};