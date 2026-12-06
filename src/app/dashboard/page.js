"use client";

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, collection, query, where, getDocs, addDoc, writeBatch, limit } from 'firebase/firestore'; 
import { auth, db } from '@/lib/firebase';
import { QRCodeSVG } from 'qrcode.react';

// 防止浮點數運算誤差的數值四捨五入工具
const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;

// 判斷是否為指定的單一 BOSS 測試帳戶
const checkIsBossAccount = (authUser, userDocData) => {
  if (!userDocData || userDocData.role !== 'admin') return false;
  const email = String(authUser?.email || userDocData?.email || '').toLowerCase();
  const name = String(userDocData?.name || '').trim().toLowerCase();
  return email.startsWith('trustsalon.taipo+91234') || name === 'boss';
};

// 從資料庫檔案、Auth Phone 或 Email 別名提取電話號碼
const extractPhoneFromAuth = (authUser, userDocData = null) => {
  if (userDocData?.phoneNumber) return String(userDocData.phoneNumber).trim();
  if (authUser?.phoneNumber) return String(authUser.phoneNumber).trim();
  const email = String(authUser?.email || '').trim();
  if (email) {
    const plusMatch = email.match(/\+([0-9]{8,15})@/);
    if (plusMatch) return plusMatch[1];
    const prefixMatch = email.match(/^([0-9]{8,15})@/);
    if (prefixMatch) return prefixMatch[1];
  }
  return '';
};

// 產生電話號碼比對變體（相容 +852 與無國碼 8 位數格式）
const getPhoneVariants = (rawPhone) => {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) return { normalized: '', variants: [] };
  const digitsOnly = trimmed.replace(/[^0-9]/g, '');
  const local8 = digitsOnly.startsWith('852') && digitsOnly.length > 8 ? digitsOnly.slice(3) : digitsOnly;
  const normalized = local8.length === 8 ? `+852${local8}` : (trimmed.startsWith('+') ? trimmed : `+852${local8}`);
  const variants = [...new Set([trimmed, local8, `+852${local8}`, normalized])].filter(Boolean);
  return { normalized, variants };
};

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState(null);
  const [memberPhone, setMemberPhone] = useState('');
  const [linkedUserIds, setLinkedUserIds] = useState([]);
  
  // BOSS 專屬測試預覽狀態
  const [isBossTester, setIsBossTester] = useState(false);
  const [testMembersList, setTestMembersList] = useState([]);
  const [selectedTestMemberId, setSelectedTestMemberId] = useState('');
  const [memberSearchFilter, setMemberSearchFilter] = useState('');

  const [balance, setBalance] = useState(0);
  const [points, setPoints] = useState(0); 
  const [expiryDate, setExpiryDate] = useState(null); 
  const [tier, setTier] = useState('基本會員 (Basic)');
  const [discount, setDiscount] = useState(1);
  const [packageBalances, setPackageBalances] = useState({}); 
  const [loading, setLoading] = useState(true);

  const [myAppointments, setMyAppointments] = useState([]); 
  const [transactions, setTransactions] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showQRModal, setShowQRModal] = useState(false);

  // 預約系統狀態
  const [showBooking, setShowBooking] = useState(false);
  const [rawStaff, setRawStaff] = useState([]);
  const [branches, setBranches] = useState([]);
  const [servicesData, setServicesData] = useState([]);
  
  const [bookingForm, setBookingForm] = useState({ branch: '', date: '', time: '', stylist: '', service: '' });
  const [bookingLoading, setBookingLoading] = useState(false);
  const [bookedSlots, setBookedSlots] = useState([]); 
  const allTimeSlots = ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];

  const [rewardsList, setRewardsList] = useState([]);
  const [tiersList, setTiersList] = useState([]); 

  // 掛載指定會員資料至畫面的共用函式（供 BOSS 切換測試對象使用）
  const applyMemberView = (targetId, targetData) => {
    const { normalized } = getPhoneVariants(targetData.phoneNumber || '');
    const tPhone = normalized || targetData.phoneNumber || '';
    setMemberPhone(tPhone);
    setLinkedUserIds([targetId]);
    setBalance(roundMoney(targetData.tDollarBalance || 0));
    setPoints(roundMoney(targetData.points || 0));
    setExpiryDate(targetData.tDollarExpiry || null);
    setTier(targetData.tier || '基本會員 (Basic)');
    setDiscount(Number(targetData.discount) || 1);
    setPackageBalances(targetData.packageBalances || {});
    setTransactions([]);
    setShowHistory(false);
    fetchMyAppointments(tPhone);
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser) {
        setUser(currentUser);
        try {
          const userDocRef = doc(db, 'users', currentUser.uid);
          const userDocSnap = await getDoc(userDocRef);
          const selfData = userDocSnap.exists() ? userDocSnap.data() : null;

          // =========================================================
          // 🛠️ 專屬 BOSS 測試模式攔截：僅此單一 BOSS 帳戶可啟用客端模擬器
          // =========================================================
          if (checkIsBossAccount(currentUser, selfData)) {
            setIsBossTester(true);
            fetchBookingData();

            // 載入會員清單供 BOSS 即時切換測試
            const allUsersSnap = await getDocs(collection(db, 'users'));
            const members = allUsersSnap.docs
              .map(d => ({ id: d.id, ...d.data() }))
              .filter(u => (u.role === 'member' || !u.role));
            members.sort((a, b) => (Number(b.tDollarBalance) || 0) - (Number(a.tDollarBalance) || 0));
            setTestMembersList(members);

            // 若網址有指定 ?previewId=xxx 則優先載入該會員，否則預設載入第一位有餘額的會員方便測試
            const urlParams = new URLSearchParams(window.location.search);
            const targetPreviewId = urlParams.get('previewId');
            const initialMember = (targetPreviewId && members.find(m => m.id === targetPreviewId)) || members[0];

            if (initialMember) {
              setSelectedTestMemberId(initialMember.id);
              applyMemberView(initialMember.id, initialMember);
            } else {
              applyMemberView(currentUser.uid, selfData);
            }
            setLoading(false);
            return;
          }

          // 若其他非 BOSS 的內部員工誤入 /dashboard，導回後台
          if (selfData && ['admin', 'manager', 'staff', 'reception'].includes(selfData.role)) {
            router.replace('/admin');
            return;
          }

          // =========================================================
          // 一般會員正常登入與舊檔自動認領流程
          // =========================================================
          const detectedPhone = extractPhoneFromAuth(currentUser, selfData);
          const { normalized: normPhone, variants: phoneVars } = getPhoneVariants(detectedPhone);
          const effectivePhone = normPhone || detectedPhone;
          setMemberPhone(effectivePhone);

          const isSelfEmptyShell = selfData &&
            !selfData.phoneNumber &&
            roundMoney(selfData.tDollarBalance || 0) === 0 &&
            roundMoney(selfData.points || 0) === 0 &&
            Object.keys(selfData.packageBalances || {}).length === 0;

          let otherMemberDocs = [];
          if (phoneVars.length > 0) {
            try {
              // 帶入 limit(5) 符合新版嚴格 Firestore Security Rules
              const dupQ = query(collection(db, 'users'), where('phoneNumber', 'in', phoneVars), limit(5));
              const dupSnap = await getDocs(dupQ);
              otherMemberDocs = dupSnap.docs.filter(
                d => d.id !== currentUser.uid && (d.data().role === 'member' || !d.data().role)
              );
            } catch (dupErr) {
              console.warn("查詢關聯會員檔案受限:", dupErr);
            }
          }

          const allRelatedIds = [currentUser.uid, ...otherMemberDocs.map(d => d.id)];
          setLinkedUserIds(allRelatedIds);

          if ((!selfData || isSelfEmptyShell) && otherMemberDocs.length > 0) {
            const defaultExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
            let mergedTDollar = 0;
            let mergedPoints = 0;
            let mergedTotalTopUp = 0;
            let mergedBranchBalances = {};
            let mergedPackages = {};
            let bestDiscount = 1;
            let bestTier = '基本會員 (Basic)';
            let chosenName = selfData?.name || '';
            let chosenBranch = 'ALL';
            let chosenNotes = selfData?.notes || '';
            let earliestCreated = new Date().toISOString();
            let isAnySuspended = selfData?.status === 'suspended';

            otherMemberDocs.forEach(d => {
              const data = d.data();
              if (data.status === 'suspended') isAnySuspended = true;
              mergedTDollar = roundMoney(mergedTDollar + Number(data.tDollarBalance || 0));
              mergedPoints = roundMoney(mergedPoints + Number(data.points || 0));
              mergedTotalTopUp = roundMoney(mergedTotalTopUp + Number(data.totalTopUp || 0));

              if (data.branchBalances && Object.keys(data.branchBalances).length > 0) {
                Object.entries(data.branchBalances).forEach(([b, v]) => {
                  mergedBranchBalances[b] = roundMoney((mergedBranchBalances[b] || 0) + Number(v || 0));
                });
              } else if (Number(data.tDollarBalance || 0) > 0 && data.branch && data.branch !== 'ALL') {
                mergedBranchBalances[data.branch] = roundMoney((mergedBranchBalances[data.branch] || 0) + Number(data.tDollarBalance || 0));
              }

              Object.entries(data.packageBalances || {}).forEach(([k, v]) => {
                mergedPackages[k] = (mergedPackages[k] || 0) + Number(v || 0);
              });

              if (Number(data.discount || 1) < bestDiscount) {
                bestDiscount = Number(data.discount);
                bestTier = data.tier || bestTier;
              } else if (bestTier === '基本會員 (Basic)' && data.tier && data.tier !== '基本會員 (Basic)') {
                bestTier = data.tier;
              }

              if (!chosenName && data.name) chosenName = data.name;
              if (chosenBranch === 'ALL' && data.branch && data.branch !== 'ALL') chosenBranch = data.branch;
              if (data.notes) chosenNotes = chosenNotes ? `${chosenNotes}\n${data.notes}` : data.notes;
              if (data.createdAt && data.createdAt < earliestCreated) earliestCreated = data.createdAt;
            });

            if (isAnySuspended) {
              alert("⚠️ 您的帳戶已被暫停使用。如有疑問請聯繫門市人員。");
              await signOut(auth);
              router.push('/login');
              return;
            }

            const claimedData = {
              name: chosenName,
              phoneNumber: effectivePhone,
              email: currentUser.email || '',
              tDollarBalance: mergedTDollar,
              branchBalances: mergedBranchBalances,
              points: mergedPoints,
              totalTopUp: mergedTotalTopUp,
              tier: bestTier,
              discount: bestDiscount,
              tDollarExpiry: defaultExpiry,
              status: 'active',
              createdAt: earliestCreated,
              migratedAt: new Date().toISOString(),
              role: 'member',
              branch: chosenBranch,
              notes: chosenNotes,
              packageBalances: mergedPackages
            };

            try {
              const claimBatch = writeBatch(db);
              claimBatch.set(userDocRef, claimedData);
              otherMemberDocs.forEach(oldDoc => {
                claimBatch.delete(doc(db, 'users', oldDoc.id));
              });
              await claimBatch.commit();
              setLinkedUserIds([currentUser.uid]);
            } catch (claimErr) {
              console.warn("自動合併受權限限制，改為唯讀掛載主檔資產:", claimErr);
            }

            setBalance(mergedTDollar);
            setPoints(mergedPoints);
            setExpiryDate(defaultExpiry);
            setTier(bestTier);
            setDiscount(bestDiscount);
            setPackageBalances(mergedPackages);
          } else if (selfData) {
            if (selfData.status === 'suspended') {
              alert("⚠️ 您的帳戶已被暫停使用。如有疑問請聯繫門市人員。");
              await signOut(auth);
              router.push('/login');
              return;
            }
            if (!selfData.phoneNumber && effectivePhone) {
              try {
                await updateDoc(userDocRef, { phoneNumber: effectivePhone });
              } catch (e) {}
            }
            setBalance(roundMoney(selfData.tDollarBalance || 0));
            setPoints(roundMoney(selfData.points || 0)); 
            setExpiryDate(selfData.tDollarExpiry || null);
            setTier(selfData.tier || '基本會員 (Basic)');
            setDiscount(Number(selfData.discount) || 1);
            setPackageBalances(selfData.packageBalances || {});
          } else {
            const defaultExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
            await setDoc(userDocRef, {
              phoneNumber: effectivePhone,
              email: currentUser.email || '',
              tDollarBalance: 0, 
              branchBalances: {},
              points: 0,
              totalTopUp: 0,     
              tier: '基本會員 (Basic)',
              discount: 1,
              tDollarExpiry: defaultExpiry,
              status: 'active',
              createdAt: new Date().toISOString(),
              role: 'member',
              branch: 'ALL',
              packageBalances: {} 
            });
            setBalance(0);
            setPoints(0);
            setExpiryDate(defaultExpiry);
          }

          fetchBookingData();
          fetchMyAppointments(effectivePhone);
        } catch (error) { console.error("資料庫錯誤:", error); }
      } else {
        router.push('/login');
      }
      setLoading(false);
    });
    return () => unsubscribe();
  }, [router]);

  const handleSelectTestMember = (memberId) => {
    setSelectedTestMemberId(memberId);
    const target = testMembersList.find(m => m.id === memberId);
    if (target) {
      applyMemberView(target.id, target);
    }
  };

  const fetchBookingData = async () => {
    const [sSnap, svSnap, rSnap, tSnap, bSnap] = await Promise.all([
      getDocs(collection(db, 'staff')), 
      getDocs(collection(db, 'services')),
      getDocs(collection(db, 'rewards')),
      getDocs(collection(db, 'tiers')),
      getDocs(collection(db, 'branches'))
    ]);
    
    setRawStaff(sSnap.docs.map(d => d.data()));
    setServicesData(svSnap.docs.map(d => d.data()));
    setRewardsList(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    setBranches(bSnap.docs.map(d => d.data().name).filter(Boolean));
    
    const tData = tSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    tData.sort((a, b) => Number(a.threshold) - Number(b.threshold));
    setTiersList(tData);
  };

  const fetchMyAppointments = async (phone) => {
    if (!phone) {
      setMyAppointments([]);
      return;
    }
    try {
      const today = new Date().toISOString().split('T')[0];
      const { variants } = getPhoneVariants(phone);
      const q = variants.length > 0
        ? query(collection(db, 'appointments'), where('phoneNumber', 'in', variants), where('status', '==', 'pending'))
        : query(collection(db, 'appointments'), where('phoneNumber', '==', phone), where('status', '==', 'pending'));
      const snap = await getDocs(q);
      const upcoming = snap.docs.map(d => ({id: d.id, ...d.data()})).filter(app => app.date >= today).sort((a,b) => a.date.localeCompare(b.date));
      setMyAppointments(upcoming);
    } catch (e) {
      console.warn("讀取預約紀錄受限:", e);
    }
  };

  useEffect(() => {
    const checkAvailableTimes = async () => {
      if (bookingForm.date && bookingForm.stylist && bookingForm.branch) {
        const q = query(
          collection(db, "appointments"), 
          where("date", "==", bookingForm.date), 
          where("stylist", "==", bookingForm.stylist), 
          where("status", "==", "pending")
        );
        const snap = await getDocs(q);
        setBookedSlots(snap.docs.map(d => d.data().time));
        setBookingForm(prev => ({...prev, time: ''}));
      } else { 
        setBookedSlots([]); 
      }
    };
    checkAvailableTimes();
  }, [bookingForm.date, bookingForm.stylist, bookingForm.branch]);

  const handleBooking = async (e) => {
    e.preventDefault();
    // 防止 BOSS 預覽測試時誤幫客戶寫入真實預約單
    if (isBossTester) {
      return alert("🛠️ 測試預覽模式：已攔截預約寫入，不會影響正式門市排班。");
    }
    if (!bookingForm.branch || !bookingForm.date || !bookingForm.time || !bookingForm.stylist || !bookingForm.service) {
       return alert("請填寫完整預約資料");
    }
    setBookingLoading(true);
    try {
      const phoneToSave = memberPhone || extractPhoneFromAuth(user);
      const { normalized } = getPhoneVariants(phoneToSave);
      await addDoc(collection(db, "appointments"), {
        userId: user.uid, 
        phoneNumber: normalized || phoneToSave, 
        ...bookingForm,
        status: "pending", 
        createdAt: new Date().toISOString()
      });
      alert(`📅 預約成功！\n期待在 ${bookingForm.date} ${bookingForm.time} 於【${bookingForm.branch}】為您服務。`);
      setShowBooking(false);
      setBookingForm({ branch: '', date: '', time: '', stylist: '', service: '' });
      fetchMyAppointments(normalized || phoneToSave);
    } catch (error) { alert("預約失敗，請稍後再試"); } finally { setBookingLoading(false); }
  };

  const redeemItem = (item) => {
    const requiredPoints = Number(item.points); 
    if (points < requiredPoints) {
      alert(`餘額不足！需要 ${requiredPoints} 積分，您目前只有 ${points} 積分。`);
      return;
    }
    alert(`【兌換提示】\n請向店員出示此畫面以兌換「${item.name}」。\n(實際扣點功能將由店員 POS 機操作)`);
  };

  const loadHistory = async () => {
    setShowHistory(true);
    try {
      const queryTasks = [];
      const idsToSearch = linkedUserIds.length > 0 ? linkedUserIds : (user?.uid ? [user.uid] : []);
      idsToSearch.forEach(id => {
        queryTasks.push(getDocs(query(collection(db, 'transactions'), where('userId', '==', id))));
      });

      const targetPhone = memberPhone || (!isBossTester ? extractPhoneFromAuth(user) : '');
      if (targetPhone) {
        const { variants } = getPhoneVariants(targetPhone);
        variants.forEach(p => {
          queryTasks.push(getDocs(query(collection(db, 'transactions'), where('phoneNumber', '==', p))));
        });
      }

      const results = await Promise.allSettled(queryTasks);
      const txMap = new Map();

      results.forEach((res) => {
        if (res.status === 'fulfilled') {
          res.value.docs.forEach(d => txMap.set(d.id, { id: d.id, ...d.data() }));
        }
      });

      const txData = Array.from(txMap.values())
        .filter(tx => tx.type !== 'assistant_bonus' && tx.service !== '助手服務')
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
      setTransactions(txData);
    } catch (e) {
      console.error("載入消費紀錄失敗:", e);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    router.push('/login');
  };

  if (loading) return <div className="min-h-screen flex items-center justify-center text-[#D4AF37] bg-[#080808]">資料同步中...</div>;

  const activePackages = Object.entries(packageBalances).filter(([_, grids]) => grids > 0);

  const availableStylists = bookingForm.branch 
    ? [...new Set(rawStaff.filter(s => s.branch === bookingForm.branch || s.branch === 'ALL').map(s => s.name))]
    : [];
  const availableServices = bookingForm.branch 
    ? [...new Set(servicesData.filter(s => !s.branch || s.branch === bookingForm.branch || s.branch === 'ALL').map(s => s.name))]
    : [];

  // 篩選 BOSS 測試選單中的會員
  const filteredTestMembers = testMembersList.filter(m => {
    if (!memberSearchFilter.trim()) return true;
    const q = memberSearchFilter.toLowerCase();
    return (m.name || '').toLowerCase().includes(q) || (m.phoneNumber || '').includes(q);
  });

  return (
    <div className="bg-[#080808] min-h-screen pb-32 font-sans text-gray-200 selection:bg-[#D4AF37] selection:text-black">
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" />
      
      {/* 🛠️ 僅單一 BOSS 帳戶可見的頂部測試模擬控制列 */}
      {isBossTester && (
        <div className="bg-emerald-950/95 border-b border-emerald-500/40 px-4 py-3 sticky top-0 z-50 backdrop-blur-md shadow-xl">
          <div className="max-w-md mx-auto space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black text-emerald-400 uppercase tracking-widest flex items-center gap-1.5">
                <i className="fa-solid fa-flask"></i> BOSS 專屬客戶端預覽模式（唯讀安全沙盒）
              </span>
              <button
                onClick={() => router.push('/admin')}
                className="text-[10px] bg-emerald-500 text-black font-black px-2.5 py-1 rounded-lg hover:bg-emerald-400 transition"
              >
                返回 TRUST OS 後台
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={memberSearchFilter}
                onChange={e => setMemberSearchFilter(e.target.value)}
                placeholder="搜尋姓名/電話..."
                className="w-28 bg-black/80 border border-emerald-500/30 rounded-xl px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-400"
              />
              <select
                value={selectedTestMemberId}
                onChange={e => handleSelectTestMember(e.target.value)}
                className="flex-1 bg-black/80 border border-emerald-500/30 rounded-xl px-3 py-1.5 text-xs text-emerald-300 font-bold outline-none focus:border-emerald-400"
              >
                {filteredTestMembers.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name || '未命名'} ({m.phoneNumber || '無電話'}) — ${roundMoney(m.tDollarBalance || 0)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      <header className={`px-6 py-8 flex justify-between items-start border-b border-white/5 bg-[#121212]/50 backdrop-blur-md ${isBossTester ? '' : 'sticky top-0'} z-40`}>
        <div className="flex flex-col">
            <h1 className="text-2xl font-black tracking-widest text-white italic">TRUST<span className="text-[#D4AF37] not-italic">.</span></h1>
            <p className="text-[10px] text-gray-500 uppercase tracking-widest mt-1">歡迎回來，尊貴的會員</p>
        </div>
        {!isBossTester && (
          <button onClick={handleSignOut} className="text-[10px] text-gray-400 hover:text-white border border-white/10 px-4 py-2 rounded-full transition uppercase tracking-widest bg-black">登出</button>
        )}
      </header>

      <main className="max-w-md mx-auto px-6 mt-8 space-y-12">
        
        {/* 1. 虛擬會員卡 */}
        <div className="bg-gradient-to-br from-[#1a1a1a] to-[#080808] rounded-[40px] p-8 relative overflow-hidden border border-[#D4AF37]/30 shadow-[0_15px_40px_rgba(212,175,55,0.1)]">
          <div className="absolute -top-10 -right-10 w-48 h-48 bg-[#D4AF37] opacity-10 rounded-full blur-3xl"></div>
          
          <div className="flex justify-between items-start mb-6 relative z-10">
            <div>
              <p className="text-[10px] text-[#D4AF37] uppercase tracking-[0.3em] mb-1 font-bold">Member ID</p>
              <h2 className="text-xl font-bold text-white tracking-widest">{memberPhone || user?.phoneNumber || 'VIP MEMBER'}</h2>
            </div>
            <div className="text-right">
              <span className="bg-[#D4AF37] text-black px-3 py-1 rounded-full text-[10px] font-black tracking-widest uppercase shadow-lg">
                {tier}
              </span>
              {discount < 1 && (
                <p className="text-xs text-[#D4AF37] font-bold mt-2">全單 {roundMoney(discount * 10)} 折優惠</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 relative z-10 pt-2">
            <div>
              <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-widest">T-Dollar 餘額</p>
              <div className="flex items-baseline gap-1">
                <span className="text-lg text-[#D4AF37] font-bold">$</span>
                <span className="text-4xl font-black tracking-tighter text-white">{balance.toLocaleString()}</span>
              </div>
            </div>
            <div className="text-right border-l border-white/5 pl-4">
              <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-widest">可用積分</p>
              <div className="flex items-baseline justify-end gap-1">
                <span className="text-3xl font-light text-[#D4AF37]">{points.toLocaleString()}</span>
                <span className="text-[10px] text-[#D4AF37] font-bold">PTS</span>
              </div>
            </div>
          </div>
        </div>

        {/* 我的預約 */}
        {myAppointments.length > 0 && (
          <div className="bg-[#121212] rounded-[32px] p-6 border border-white/5 relative overflow-hidden">
             <div className="absolute top-0 right-0 w-16 h-16 bg-[#D4AF37]/5 rounded-bl-[60px] -z-10"></div>
             <h3 className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-4 flex items-center gap-2">
               <i className="fa-regular fa-calendar-check text-[#D4AF37]"></i> Upcoming Appointments
             </h3>
             <div className="space-y-3">
               {myAppointments.map(app => (
                 <div key={app.id} className="bg-black border border-white/5 p-4 rounded-2xl flex justify-between items-center relative overflow-hidden group">
                   <div className="absolute left-0 top-0 bottom-0 w-1 bg-[#D4AF37]"></div>
                   <div className="pl-3">
                     <p className="text-white font-bold text-sm mb-1">{app.date} <span className="text-[#D4AF37] ml-2">{app.time}</span></p>
                     <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">
                       <i className="fa-solid fa-scissors mr-1"></i>{app.stylist} | {app.service}
                     </p>
                     {app.branch && <p className="text-[9px] text-gray-500 mt-1">📍 {app.branch}</p>}
                   </div>
                 </div>
               ))}
             </div>
          </div>
        )}

        {/* 消費紀錄 */}
        <div className="mt-4">
          <button onClick={loadHistory} className="w-full bg-[#1a1a1a] border border-white/10 py-5 rounded-2xl flex flex-col items-center justify-center gap-2 hover:border-[#D4AF37]/50 transition-colors">
            <i className="fa-solid fa-clock-rotate-left text-[#D4AF37] text-xl"></i>
            <span className="text-[10px] font-bold text-gray-300 uppercase tracking-widest">消費紀錄</span>
          </button>
        </div>

        {/* 我的專屬套票區塊 */}
        {activePackages.length > 0 && (
          <div className="pt-4 border-t border-white/5">
            <h3 className="text-xs font-black text-white uppercase tracking-widest flex items-center gap-2 mb-4">
               <i className="fa-solid fa-ticket text-purple-400"></i> 我的專屬套票 / 次數券
            </h3>
            <div className="space-y-3">
              {activePackages.map(([pkgName, grids]) => (
                 <div key={pkgName} className="bg-gradient-to-r from-purple-900/20 to-black border border-purple-500/30 p-5 rounded-2xl flex justify-between items-center shadow-lg">
                    <div>
                      <p className="text-white font-bold">{pkgName}</p>
                      <p className="text-[10px] text-gray-500 mt-1">結帳時可直接出示條碼扣除格數</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] text-purple-400 uppercase tracking-widest mb-1">剩餘次數</p>
                      <p className="text-2xl font-black text-white font-mono">{grids} <span className="text-xs font-normal text-gray-500">格</span></p>
                    </div>
                 </div>
              ))}
            </div>
          </div>
        )}

        {/* 門市儲值與會員權益 */}
        <div className="pt-4 border-t border-white/5">
          <div className="flex justify-between items-end mb-6">
            <div>
               <h3 className="text-xs font-black text-white uppercase tracking-widest flex items-center gap-2 mb-1">
                 <i className="fa-solid fa-crown text-[#D4AF37]"></i> 會員權益與升級說明
               </h3>
               <p className="text-[10px] text-gray-500">門市 1:1 儲值 T-Dollar，累積門檻享尊屬折扣</p>
            </div>
          </div>
          
          <div className="space-y-3 mb-8">
            {tiersList.map(t => (
               <div key={t.id} className={`p-5 rounded-2xl border flex justify-between items-center transition-all ${tier === t.name ? 'bg-[#D4AF37]/10 border-[#D4AF37]/50 shadow-[0_0_15px_rgba(212,175,55,0.15)]' : 'bg-[#121212] border-white/5 opacity-80'}`}>
                 <div>
                   <div className="flex items-center gap-2 mb-1">
                     <p className={`font-bold ${tier === t.name ? 'text-[#D4AF37]' : 'text-white'}`}>{t.name}</p>
                     {tier === t.name && <span className="text-[8px] bg-[#D4AF37] text-black px-2 py-0.5 rounded-md font-black uppercase">當前等級</span>}
                   </div>
                   <p className="text-[10px] text-gray-400">充值滿 <span className="text-white font-bold">${t.threshold}</span> HKD</p>
                 </div>
                 <div className="text-right">
                   <p className={`text-xl font-black ${Number(t.discount) < 1 ? 'text-green-400' : 'text-gray-500'}`}>
                     {Number(t.discount) < 1 ? `${roundMoney(Number(t.discount) * 10)} 折` : '原價'}
                   </p>
                   {t.tag && <p className="text-[8px] text-gray-500 uppercase tracking-widest">{t.tag}</p>}
                 </div>
               </div>
            ))}
          </div>

          <div className="bg-[#121212] border border-dashed border-white/20 rounded-[32px] p-8 text-center">
             <i className="fa-solid fa-store text-4xl text-gray-600 mb-4"></i>
             <h4 className="text-white font-bold text-lg mb-2">門市儲值 · 無縫升級</h4>
             <p className="text-xs text-gray-500 leading-relaxed mb-6">請親臨門市辦理充值。儲值金額將 <strong className="text-[#D4AF37]">1:1 全數轉換為 T-Dollar</strong> 並贈送專屬積分。系統將自動為您累計金額並即時升級折扣權益！</p>
             <div className="flex justify-center gap-4 text-[10px] font-bold text-gray-400 tracking-widest uppercase">
                <span><i className="fa-brands fa-alipay text-blue-400 mr-1"></i> Alipay</span>
                <span><i className="fa-brands fa-cc-visa text-blue-600 mr-1"></i> Visa</span>
                <span><i className="fa-solid fa-money-bill text-green-400 mr-1"></i> Cash</span>
             </div>
          </div>
        </div>

        {/* 積分換領商城 */}
        <div className="pt-4 border-t border-white/5 pb-10">
           <div className="flex justify-between items-end mb-6">
            <div>
               <h3 className="text-xs font-black text-white uppercase tracking-widest flex items-center gap-2 mb-1">
                 <i className="fa-solid fa-gift text-[#D4AF37]"></i> 積分換領專區
               </h3>
               <p className="text-[10px] text-gray-500">使用 Trust Points 兌換專屬禮遇</p>
            </div>
            <span className="text-[10px] text-[#D4AF37] border border-[#D4AF37] px-2 py-1 rounded-md font-bold">你有 {points} 積分</span>
          </div>

          {rewardsList.length === 0 ? (
            <div className="bg-[#121212] border border-dashed border-white/10 rounded-3xl p-8 text-center text-gray-500 text-xs tracking-widest uppercase">
               目前尚無可兌換之商品
            </div>
          ) : (
            <div className="flex overflow-x-auto gap-4 pb-4 no-scrollbar snap-x">
              {rewardsList.map(item => (
                <div key={item.id} className="min-w-[200px] bg-[#121212] border border-white/5 rounded-3xl p-5 snap-start flex flex-col justify-between relative group">
                  {item.tag && <div className="absolute top-3 right-3 text-[8px] bg-red-500 text-white px-2 py-0.5 rounded-full font-bold">{item.tag}</div>}
                  
                  <div>
                    <div className="text-4xl mb-4 grayscale group-hover:grayscale-0 transition-all">{item.icon || '🎁'}</div>
                    <h4 className="text-white font-bold text-sm mb-2 leading-snug">{item.name}</h4>
                  </div>
                  
                  <div className="mt-4 pt-4 border-t border-white/5 flex justify-between items-center">
                     <span className="text-xs font-black text-[#D4AF37]">{item.points} <span className="text-[8px] font-normal">PTS</span></span>
                     <button onClick={() => redeemItem(item)} className={`text-[10px] px-3 py-1.5 rounded-full font-bold transition ${points >= Number(item.points) ? 'bg-white text-black hover:bg-[#D4AF37]' : 'bg-white/10 text-gray-500 cursor-not-allowed'}`}>
                       {points >= Number(item.points) ? '兌換' : '積分不足'}
                     </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

      </main>

      {/* Modal 組件：預約系統 */}
      {showBooking && (
        <div className="fixed inset-0 bg-black/95 z-[70] flex items-center justify-center p-6 backdrop-blur-xl">
          <div className="bg-[#121212] w-full max-w-sm rounded-[40px] p-8 border border-white/10 relative shadow-2xl">
            <button onClick={() => setShowBooking(false)} className="absolute top-6 right-6 text-gray-500 hover:text-white"><i className="fa-solid fa-xmark text-xl"></i></button>
            <h3 className="text-2xl font-black text-white italic mb-8 border-b border-white/10 pb-4">Reservation</h3>
            
            <form onSubmit={handleBooking} className="space-y-6">
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-[#D4AF37] uppercase tracking-widest">1. 選擇預約門市</label>
                <select 
                  required 
                  className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white text-sm outline-none focus:border-[#D4AF37]" 
                  value={bookingForm.branch} 
                  onChange={e => setBookingForm({...bookingForm, branch: e.target.value, stylist: '', time: '', service: ''})} 
                >
                  <option value="">選擇門市...</option>
                  {branches.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>

              <div className={`space-y-2 transition-opacity ${!bookingForm.branch ? 'opacity-30 pointer-events-none' : 'opacity-100'}`}>
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">2. 日期與設計師</label>
                <input type="date" required disabled={!bookingForm.branch} min={new Date().toISOString().split('T')[0]} className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37] mb-3" value={bookingForm.date} onChange={e => setBookingForm({...bookingForm, date: e.target.value})} />
                
                <select required disabled={!bookingForm.branch} className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white text-sm outline-none focus:border-[#D4AF37]" value={bookingForm.stylist} onChange={e => setBookingForm({...bookingForm, stylist: e.target.value})}>
                  <option value="">選擇髮型師...</option>
                  {availableStylists.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>

              {bookingForm.date && bookingForm.stylist && bookingForm.branch && (
                <div className="space-y-2 animate-fade-in">
                  <label className="text-[10px] font-bold text-[#D4AF37] uppercase tracking-widest">3. 選擇時段</label>
                  <div className="grid grid-cols-3 gap-2">
                    {allTimeSlots.map(t => {
                      const isBooked = bookedSlots.includes(t);
                      return (
                        <button
                          key={t} type="button" disabled={isBooked}
                          onClick={() => setBookingForm({...bookingForm, time: t})}
                          className={`py-3 rounded-xl text-xs font-bold transition-all ${isBooked ? 'bg-white/5 text-gray-800 cursor-not-allowed line-through' : bookingForm.time === t ? 'bg-[#D4AF37] text-black shadow-[0_0_15px_rgba(212,175,55,0.4)]' : 'bg-black border border-white/10 text-white hover:border-[#D4AF37]'}`}
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className={`space-y-2 pt-2 transition-opacity ${!bookingForm.branch ? 'opacity-30 pointer-events-none' : 'opacity-100'}`}>
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">4. 服務項目</label>
                <select required disabled={!bookingForm.branch} className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white text-sm outline-none focus:border-[#D4AF37]" value={bookingForm.service} onChange={e => setBookingForm({...bookingForm, service: e.target.value})}>
                  <option value="">選擇服務項目...</option>
                  {availableServices.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>

              <button type="submit" disabled={bookingLoading || !bookingForm.time || !bookingForm.branch} className="w-full bg-white text-black font-black py-5 rounded-2xl uppercase tracking-widest text-[10px] hover:bg-[#D4AF37] transition-all disabled:opacity-20 mt-4 shadow-xl">
                {bookingLoading ? "Processing..." : "Confirm Booking"}
              </button>
            </form>
          </div>
        </div>
      )}

      {showQRModal && (
        <div className="fixed inset-0 bg-black/95 z-[100] flex flex-col justify-center items-center backdrop-blur-md p-8" onClick={() => setShowQRModal(false)}>
          <div className="bg-white p-8 rounded-[40px] flex flex-col items-center shadow-[0_0_60px_rgba(255,255,255,0.15)]" onClick={e => e.stopPropagation()}>
            <QRCodeSVG value={memberPhone || user?.phoneNumber || user?.uid || ''} size={220} bgColor={"#ffffff"} fgColor={"#000000"} level={"H"} />
            <div className="mt-6 text-black font-black text-2xl tracking-[0.2em]">{memberPhone || user?.phoneNumber || ''}</div>
            <p className="text-[10px] font-bold text-gray-400 mt-2 uppercase tracking-widest">出示此條碼結帳扣款</p>
          </div>
        </div>
      )}

      {/* History Modal */}
      {showHistory && (
        <div className="fixed inset-0 bg-black/90 z-50 flex flex-col justify-end backdrop-blur-sm">
          <div className="bg-[#121212] w-full h-[85vh] rounded-t-[40px] p-8 overflow-hidden flex flex-col border-t border-white/10 shadow-[0_-10px_50px_rgba(0,0,0,0.5)]">
            <div className="flex justify-between items-center mb-8 border-b border-white/10 pb-4">
              <h3 className="text-2xl font-black text-white italic">History</h3>
              <button onClick={() => setShowHistory(false)} className="text-gray-400 w-10 h-10 bg-white/10 rounded-full hover:bg-white hover:text-black transition-colors"><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-4 no-scrollbar pb-10">
              {transactions.map((tx) => (
                <div key={tx.id} className="bg-black/50 p-6 rounded-3xl border border-white/5 flex justify-between items-center gap-4 hover:border-white/20 transition-colors">
                  <div>
                    <div className="text-white font-bold flex flex-wrap items-center gap-2">
                      <span>
                        {tx.type === 'topup' ? '門市增值 (Top-up)' : 
                         tx.type === 'buy_package' ? `購買套票: ${tx.packageName}` : 
                         tx.type === 'deduct_package' ? `扣抵套票: ${tx.packageName}` : 
                         tx.type === 'deduct_points' ? 'T-Point 積分折抵' :
                         tx.type === 'admin_adjustment' ? `系統調整 (${tx.note || '無備註'})` : 
                         tx.service}
                      </span>
                       
                      {tx.branch && tx.branch !== 'ALL' && (
                        <span className="text-[9px] border border-gray-600 text-gray-400 px-1.5 py-0.5 rounded font-bold uppercase tracking-widest">
                          📍 {tx.branch}
                        </span>
                      )}

                      {tx.stylist && (
                        <span className="text-[9px] bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#D4AF37] px-2 py-0.5 rounded font-bold tracking-widest">
                          ✂️ {tx.stylist}
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-gray-500 mt-1.5 uppercase tracking-widest">{new Date(tx.timestamp).toLocaleString('zh-HK')}</p>
                    
                    {tx.pointsAdded > 0 && (
                      <p className="text-[10px] text-[#D4AF37] font-bold mt-1">
                        獲得 {roundMoney(tx.pointsAdded)} 積分 
                        {tx.upgradeBonusAdded > 0 && <span className="text-purple-400 ml-1">(含升級獎勵 +{roundMoney(tx.upgradeBonusAdded)})</span>}
                      </p>
                    )}
                    {tx.pointsAdded < 0 && (
                      <p className="text-[10px] text-gray-400 font-bold mt-1">
                        積分變動 {roundMoney(tx.pointsAdded)} PTS
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`text-xl font-black ${
                      tx.type === 'topup' ? 'text-green-400' : 
                      tx.type === 'buy_package' || tx.type === 'deduct_package' ? 'text-purple-400' : 
                      tx.type === 'deduct_points' ? 'text-blue-400' :
                      tx.type === 'admin_adjustment' && tx.tDollarAdded > 0 ? 'text-green-400' : 'text-white'
                    }`}>
                      {tx.type === 'topup' ? `+$${roundMoney(tx.tDollarAdded)}` : 
                       tx.type === 'buy_package' ? `+${tx.gridsAdded} 格` :
                       tx.type === 'deduct_package' ? `-${tx.deductedGrids} 格` :
                       tx.type === 'deduct_points' ? `-${roundMoney(tx.pointsDeducted)} PTS` :
                       tx.type === 'admin_adjustment' && tx.tDollarAdded !== 0 ? (tx.tDollarAdded > 0 ? `+$${roundMoney(tx.tDollarAdded)}` : `-$${roundMoney(Math.abs(tx.tDollarAdded))}`) :
                       tx.amount > 0 ? `-$${roundMoney(tx.amount)}` : ''}
                    </p>
                    {(tx.type === 'deduct' || tx.type === 'member_cash') && tx.discountRate < 1 && (
                      <p className="text-[10px] text-green-400 mt-1">{roundMoney(tx.discountRate * 10)} 折優惠</p>
                    )}
                  </div>
                </div>
              ))}
              {transactions.length === 0 && <p className="text-center text-gray-500 text-sm mt-10">尚無消費紀錄</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
