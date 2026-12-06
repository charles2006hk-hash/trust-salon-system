"use client";

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore'; 
import { auth, db } from '@/lib/firebase';
import Link from 'next/link';

// 🔒 嚴格鎖定指定的單一測試用 Boss 帳戶（其他 admin 亦不可見）
const checkIsBossTestAccount = (userData) => {
  if (!userData || userData.role !== 'admin') return false;
  const email = String(userData.email || '').toLowerCase();
  const name = String(userData.name || '').trim().toLowerCase();
  return email.startsWith('trustsalon.taipo+91234') || name === 'boss';
};

export default function AdminLayout({ children }) {
  const router = useRouter();
  const pathname = usePathname(); 
  const [userData, setUserData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // ==========================================
  // 👑 系統權限與模組定義區
  // ==========================================
  const ALL_MODULES = [
    { id: 'pos', name: '前台收銀 (POS)', icon: 'fa-cash-register', path: '/admin/pos' },
    { id: 'manage', name: '資料管理 (CMS)', icon: 'fa-sliders', path: '/admin/manage' },
    { id: 'users', name: '用戶與權限', icon: 'fa-users-gear', path: '/admin/users' },
    { id: 'finance', name: '全店財務報表', icon: 'fa-chart-pie', path: '/admin/finance' },
    { id: 'performance', name: '我的業績抽成', icon: 'fa-chart-simple', path: '/admin/my-performance' },
    { id: 'system-logs', name: '全局審計日誌', icon: 'fa-user-shield', path: '/admin/system-logs' } 
  ];

  const ROLE_PERMISSIONS = {
    admin: ['pos', 'manage', 'users', 'finance', 'performance', 'system-logs'], 
    manager: ['pos', 'manage', 'users', 'finance', 'performance'], 
    staff: ['pos', 'performance'],                     
    reception: ['pos', 'users']                                  
  };
  // ==========================================

  useEffect(() => {
    if (pathname === '/admin/login') {
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const docRef = doc(db, 'users', user.uid);
          const docSnap = await getDoc(docRef);
          
          if (docSnap.exists()) {
            const data = docSnap.data();
            if (!data.role || data.role === 'member') {
              router.push('/dashboard');
              return;
            }
            if (!ROLE_PERMISSIONS[data.role]) {
              data.role = 'reception'; 
            }
            setUserData({
              ...data,
              email: data.email || user.email || ''
            });
          }
        } catch (error) { console.error("讀取權限失敗:", error); }
      } else {
        router.push('/admin/login');
      }
      setLoading(false);
    });
    return () => unsubscribe();
  }, [router, pathname]);

  const handleSignOut = async () => {
    await signOut(auth);
    router.push('/admin/login');
  };

  if (pathname === '/admin/login') return children;
  
  if (loading) return <div className="min-h-screen flex items-center justify-center text-[#D4AF37] bg-[#080808] tracking-widest text-sm font-bold">驗證系統權限中...</div>;
  if (!userData) return null;

  const isBossTester = checkIsBossTestAccount(userData);
  const allowedModuleIds = ROLE_PERMISSIONS[userData.role] || [];
  const allowedModules = ALL_MODULES.filter(module => allowedModuleIds.includes(module.id));
  const allowedPaths = allowedModules.map(m => m.path);

  // 依角色分流：老闆與經理留首頁，前台與員工直達 POS 收銀台
  if (pathname === '/admin') {
    if (userData.role === 'staff' || userData.role === 'reception') {
      router.replace('/admin/pos');
      return null;
    }
  }
  
  // 允許訪問 `/admin` 根目錄、允許的子路由，以及專屬 Boss 測試帳戶瀏覽 `/dashboard`
  const hasPermission =
    pathname === '/admin' ||
    allowedPaths.some(path => pathname.startsWith(path)) ||
    (isBossTester && pathname.startsWith('/dashboard'));
  
  if (!hasPermission) {
    setTimeout(() => { router.replace(allowedPaths[0] || '/dashboard'); }, 1500);
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#080808] text-red-500 flex-col space-y-4">
        <i className="fa-solid fa-shield-halved text-6xl mb-2 opacity-80"></i>
        <h1 className="text-3xl font-black tracking-widest uppercase">Access Denied</h1>
        <p className="text-gray-500 text-xs tracking-[0.3em] font-bold">權限不足，系統正在攔截並重新導向...</p>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-[#080808] font-sans selection:bg-[#D4AF37] selection:text-black overflow-hidden relative">
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" />
      
      {isSidebarOpen && (
        <div className="fixed inset-0 bg-black/80 z-40 md:hidden backdrop-blur-sm transition-opacity" onClick={() => setIsSidebarOpen(false)}></div>
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 w-64 bg-[#121212] border-r border-white/5 flex flex-col transform ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'} md:relative md:translate-x-0 transition-transform duration-300 ease-in-out shadow-2xl md:shadow-none`}>
        <button onClick={() => setIsSidebarOpen(false)} className="md:hidden absolute top-6 right-6 text-gray-400 hover:text-white">
           <i className="fa-solid fa-xmark text-xl"></i>
        </button>

        <Link href="/admin" onClick={() => setIsSidebarOpen(false)} className="p-6 border-b border-white/5 flex items-center gap-4 mt-2 md:mt-0 cursor-pointer hover:bg-white/5 transition-colors group">
          <div className="w-12 h-12 rounded-xl bg-black border border-[#D4AF37]/30 flex items-center justify-center p-1.5 shadow-[0_0_15px_rgba(212,175,55,0.15)] shrink-0 group-hover:border-[#D4AF37] transition-colors">
            <img src="/images/logo-royal.png" alt="TRUST Logo" className="w-full h-full object-contain" />
          </div>
          <div className="flex flex-col overflow-hidden">
            <h2 className="text-lg font-black text-white tracking-widest italic truncate group-hover:text-[#D4AF37] transition-colors">TRUST<span className="text-[#D4AF37] not-italic">.</span>OS</h2>
            <p className="text-[9px] text-[#D4AF37] uppercase tracking-[0.3em] font-bold truncate">Salon System</p>
          </div>
        </Link>
        
        <nav className="flex-1 p-4 space-y-2 overflow-y-auto custom-scrollbar">
          <p className="text-[10px] font-bold text-gray-600 uppercase tracking-widest px-4 mb-4 mt-4">Modules</p>
          
          <Link href="/admin" onClick={() => setIsSidebarOpen(false)}
            className={`flex items-center gap-4 px-4 py-3.5 rounded-2xl text-sm font-bold transition-all ${
              pathname === '/admin' ? 'bg-[#D4AF37] text-black shadow-lg shadow-[#D4AF37]/20' : 'text-gray-400 hover:bg-white/5 hover:text-white'
            }`}>
            <i className={`fa-solid fa-house w-5 text-center ${pathname === '/admin' ? 'text-black' : 'text-[#D4AF37]'}`}></i>
            返回系統首頁
          </Link>

          <div className="my-2 border-t border-white/5 mx-4"></div>

          {allowedModules.map(item => {
            const isActive = pathname.startsWith(item.path);
            const isSystemLogs = item.id === 'system-logs';
            
            return (
              <Link key={item.id} href={item.path} onClick={() => setIsSidebarOpen(false)}
                className={`flex items-center gap-4 px-4 py-3.5 rounded-2xl text-sm font-bold transition-all ${
                  isActive 
                    ? (isSystemLogs ? 'bg-purple-500/20 text-purple-400 border-l-4 border-purple-500 shadow-lg shadow-purple-500/10' : 'bg-[#D4AF37]/20 text-[#D4AF37] border-l-4 border-[#D4AF37]') 
                    : 'text-gray-400 hover:bg-white/5 hover:text-white'
                }`}>
                <i className={`fa-solid ${item.icon} w-5 text-center ${
                  isActive ? (isSystemLogs ? 'text-purple-400' : 'text-[#D4AF37]') : (isSystemLogs ? 'text-purple-500/50' : 'text-gray-500')
                }`}></i>
                {item.name}
              </Link>
            );
          })}

          {/* 🔒 僅指定 Boss 測試帳戶可見：客戶端畫面測試入口 */}
          {isBossTester && (
            <>
              <div className="my-3 border-t border-emerald-500/20 mx-4"></div>
              <Link
                href="/dashboard"
                onClick={() => setIsSidebarOpen(false)}
                className={`flex items-center gap-4 px-4 py-3.5 rounded-2xl text-sm font-bold transition-all border border-dashed ${
                  pathname.startsWith('/dashboard')
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400'
                    : 'text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10'
                }`}
              >
                <i className="fa-solid fa-mobile-screen-button w-5 text-center text-emerald-400"></i>
                <span>客戶端瀏覽 (測試)</span>
              </Link>
            </>
          )}
        </nav>

        <div className="p-6 border-t border-white/5 bg-black/20">
          <div className="flex items-center gap-3 mb-4">
             <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-white font-bold uppercase shrink-0">
               {userData.email ? userData.email[0] : <i className="fa-solid fa-user"></i>}
             </div>
             <div className="overflow-hidden">
               <p className="text-xs font-bold text-white truncate">{userData.email || userData.phoneNumber || 'User'}</p>
               <p className="text-[10px] text-gray-500 uppercase tracking-widest truncate">{userData.role}</p>
             </div>
          </div>
          <button onClick={handleSignOut} className="w-full py-2.5 rounded-xl bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white text-xs font-bold transition flex items-center justify-center gap-2">
            <i className="fa-solid fa-power-off"></i> 登出系統
          </button>
        </div>
      </aside>

      <main className="flex-1 h-screen overflow-y-auto relative bg-[#080808]">
         <div className="md:hidden bg-[#121212]/95 backdrop-blur-md p-4 flex justify-between items-center border-b border-white/5 sticky top-0 z-30 shadow-lg">
            <div className="flex items-center gap-4">
              <button onClick={() => setIsSidebarOpen(true)} className="text-gray-400 hover:text-[#D4AF37] text-xl transition-colors">
                <i className="fa-solid fa-bars"></i>
              </button>
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 bg-black rounded flex items-center justify-center p-0.5 border border-[#D4AF37]/30">
                  <img src="/images/logo-royal.png" alt="Logo" className="w-full h-full object-contain" />
                </div>
                <span className="text-sm font-black text-white italic tracking-widest">TRUST<span className="text-[#D4AF37] not-italic">.</span>OS</span>
              </div>
            </div>
            <div className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center text-[10px] text-white font-bold uppercase border border-white/5">
               {userData.role.substring(0, 1)}
            </div>
         </div>
         {children}
      </main>

      <style jsx global>{`
        .custom-scrollbar::-webkit-scrollbar { width: 4px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #333; border-radius: 10px; }
      `}</style>
    </div>
  );
}
```[cite: 21]

---

### 2. 請覆蓋 `src/app/admin/page.js`

```javascript
"use client";

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore'; 
import { auth, db } from '@/lib/firebase';

// 🔒 嚴格鎖定指定的單一測試用 Boss 帳戶（其他 admin 亦不可見）
const checkIsBossTestAccount = (userData) => {
  if (!userData || userData.role !== 'admin') return false;
  const email = String(userData.email || '').toLowerCase();
  const name = String(userData.name || '').trim().toLowerCase();
  return email.startsWith('trustsalon.taipo+91234') || name === 'boss';
};

export default function AdminHub() {
  const router = useRouter();
  const [userData, setUserData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const docRef = doc(db, 'users', user.uid);
          const docSnap = await getDoc(docRef);
          
          if (docSnap.exists()) {
            const data = docSnap.data();
            if (!data.role || data.role === 'member') {
              alert("⚠️ 權限不足：您是普通會員，系統將自動跳轉至會員中心。");
              router.push('/dashboard');
              return;
            }
            setUserData({
              ...data,
              email: data.email || user.email || ''
            });
          }
        } catch (error) {
          console.error("讀取權限失敗:", error);
        }
      } else {
        router.push('/admin/login');
      }
      setLoading(false);
    });
    return () => unsubscribe();
  }, [router]);

  const handleSignOut = async () => {
    await signOut(auth);
    router.push('/admin/login');
  };

  if (loading) return <div className="min-h-screen flex items-center justify-center text-[#D4AF37] bg-[#080808]">驗證安全權限中...</div>;
  if (!userData) return null;

  const isBossTester = checkIsBossTestAccount(userData);

  return (
    <div className="bg-[#080808] min-h-screen text-gray-200 p-8 font-sans selection:bg-[#D4AF37] selection:text-black">
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" />
      
      <div className="max-w-6xl mx-auto">
        <header className="flex flex-col md:flex-row justify-between items-start md:items-end mb-16 border-b border-white/5 pb-8 gap-6">
          <div>
            <h1 className="text-4xl font-black text-white italic tracking-tighter">TRUST <span className="text-[#D4AF37]">OS</span></h1>
            <p className="text-[10px] text-gray-500 uppercase tracking-[0.4em] mt-2 font-bold">Salon Operating System</p>
          </div>
          <div className="flex items-center gap-6">
            <div className="text-right">
              <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mb-1">Current User</p>
              <p className="text-sm font-bold text-white flex items-center justify-end gap-2">
                 {userData.name || userData.phoneNumber} 
                 <span className={`text-[9px] px-2 py-0.5 rounded uppercase tracking-widest font-bold ${
                   userData.role === 'admin' ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 
                   userData.role === 'manager' ? 'bg-purple-500/20 text-purple-400 border border-purple-500/30' : 
                   userData.role === 'reception' ? 'bg-green-500/20 text-green-400 border border-green-500/30' : 
                   'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                 }`}>
                   {userData.role}
                 </span>
              </p>
            </div>
            <button onClick={handleSignOut} className="w-12 h-12 rounded-full bg-white/5 hover:bg-red-500/20 hover:text-red-500 text-gray-400 flex items-center justify-center transition-colors border border-white/10 hover:border-red-500/50">
              <i className="fa-solid fa-power-off"></i>
            </button>
          </div>
        </header>

        <h2 className="text-xs font-black text-gray-500 uppercase tracking-[0.3em] mb-8">選擇作業模組 (Modules)</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          
          {/* 模組 1：POS 收銀 (Admin, Manager, Reception, Staff 可見) */}
          {['admin', 'manager', 'reception', 'staff'].includes(userData.role) && (
            <div onClick={() => router.push('/admin/pos')} className="bg-[#121212] p-8 rounded-[32px] border border-white/5 hover:border-[#D4AF37]/50 cursor-pointer transition-all group shadow-xl flex flex-col justify-between h-full">
              <div>
                <div className="w-16 h-16 rounded-2xl bg-[#D4AF37]/10 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                  <i className="fa-solid fa-cash-register text-2xl text-[#D4AF37]"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2">前台 POS 收銀</h3>
                <p className="text-xs text-gray-500 leading-relaxed">現場報到、服務派單、購物車結帳與客席增值售票。</p>
              </div>
            </div>
          )}

          {/* 模組 2：用戶與權限 (Admin, Manager, Reception 可見) */}
          {['admin', 'manager', 'reception'].includes(userData.role) && (
            <div onClick={() => router.push('/admin/users')} className="bg-[#121212] p-8 rounded-[32px] border border-white/5 hover:border-blue-500/50 cursor-pointer transition-all group shadow-xl flex flex-col justify-between h-full">
              <div>
                <div className="w-16 h-16 rounded-2xl bg-blue-500/10 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                  <i className="fa-solid fa-users-gear text-2xl text-blue-400"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2">用戶與權限管理</h3>
                <p className="text-xs text-gray-500 leading-relaxed">新增客戶檔案、管理員工系統權限，以及手動資產調整。</p>
              </div>
            </div>
          )}

          {/* 模組 3：CMS 管理 (Admin, Manager, Staff 可見) */}
          {['admin', 'manager', 'staff'].includes(userData.role) && (
            <div onClick={() => router.push('/admin/manage')} className="bg-[#121212] p-8 rounded-[32px] border border-white/5 hover:border-white/30 cursor-pointer transition-all group shadow-xl flex flex-col justify-between h-full">
              <div>
                <div className="w-16 h-16 rounded-2xl bg-white/5 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                  <i className="fa-solid fa-sliders text-2xl text-gray-300"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2">CMS 資料引擎</h3>
                <p className="text-xs text-gray-500 leading-relaxed">服務定價、髮型師設定、全局參數與官網行銷活動上架。</p>
              </div>
            </div>
          )}

          {/* 模組 4：我的業績與提成 (給 Admin, Manager, Staff 的個人激勵中心) */}
          {['admin', 'manager', 'staff'].includes(userData.role) && (
            <div onClick={() => router.push('/admin/my-performance')} className="bg-gradient-to-br from-[#1a1a1a] to-[#080808] p-8 rounded-[32px] border border-[#D4AF37]/30 hover:border-[#D4AF37] cursor-pointer transition-all group shadow-[0_0_30px_rgba(212,175,55,0.1)] relative overflow-hidden flex flex-col justify-between h-full">
              <div className="absolute top-0 right-0 p-6 opacity-10 group-hover:opacity-20 transition-opacity">
                <i className="fa-solid fa-hand-holding-dollar text-7xl text-[#D4AF37]"></i>
              </div>
              <div>
                <div className="w-16 h-16 rounded-2xl bg-[#D4AF37] flex items-center justify-center mb-6 group-hover:scale-110 transition-transform shadow-lg relative z-10">
                  <i className="fa-solid fa-chart-simple text-2xl text-black"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2 relative z-10">我的業績與提成</h3>
                <p className="text-xs text-gray-400 leading-relaxed relative z-10">
                  查看您專屬的當月服務客數、創造總營業額與實得抽成明細。
                </p>
              </div>
            </div>
          )}

          {/* 模組 5：全局審計日誌 (僅 Admin 可見) */}
          {userData.role === 'admin' && (
            <div onClick={() => router.push('/admin/system-logs')} className="bg-[#121212] p-8 rounded-[32px] border border-white/5 hover:border-purple-500/50 cursor-pointer transition-all group shadow-xl flex flex-col justify-between h-full">
              <div>
                <div className="w-16 h-16 rounded-2xl bg-purple-500/10 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                  <i className="fa-solid fa-user-shield text-2xl text-purple-400"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2">全局審計日誌</h3>
                <p className="text-xs text-gray-500 leading-relaxed">
                  系統安全監控中心。追蹤所有單據修改、帳務異動與敏感操作軌跡。
                </p>
              </div>
            </div>
          )}

          {/* 🔒 模組 6：客戶端頁面瀏覽（僅限指定單一 Boss 測試帳戶可見） */}
          {isBossTester && (
            <div onClick={() => router.push('/dashboard')} className="bg-gradient-to-br from-emerald-950/60 to-[#080808] p-8 rounded-[32px] border border-emerald-500/40 hover:border-emerald-400 cursor-pointer transition-all group shadow-[0_0_25px_rgba(16,185,129,0.12)] flex flex-col justify-between h-full">
              <div>
                <div className="w-16 h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                  <i className="fa-solid fa-mobile-screen-button text-2xl text-emerald-400"></i>
                </div>
                <h3 className="text-lg font-bold text-white mb-2 flex items-center gap-2 flex-wrap">
                  <span>客戶端頁面瀏覽</span>
                  <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded uppercase tracking-widest">
                    BOSS 測試
                  </span>
                </h3>
                <p className="text-xs text-gray-400 leading-relaxed">
                  測試用入口。直接進入客戶端介面，可切換檢視任意會員資料與消費紀錄顯示效果。
                </p>
              </div>
            </div>
          )}

        </div>
        
        {/* 給純員工 (Staff) 的專屬問候語 */}
        {userData.role === 'staff' && (
           <div className="mt-12 text-center text-gray-600 font-bold tracking-widest text-sm border border-dashed border-white/5 py-10 rounded-[32px]">
             您目前使用的是員工帳號，僅開放查閱個人薪資與基礎店務模組。
           </div>
        )}
      </div>
    </div>
  );
}
```[cite: 22]
