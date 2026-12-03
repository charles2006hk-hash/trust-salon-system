"use client";

import { useState, useEffect } from 'react';
import { db, auth } from '@/lib/firebase';
import { collection, query, where, getDocs, doc, runTransaction, onSnapshot, addDoc, deleteDoc, getDoc } from 'firebase/firestore';
import { onAuthStateChanged, signOut } from 'firebase/auth'; 
import { useRouter } from 'next/navigation';
import { Toaster, toast } from 'react-hot-toast';

// 防止浮點數運算誤差的金額四捨五入工具
const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;

// 安全組裝補單日期與當前時分秒（避免 new Date('YYYY-MM-DD') 時區偏移跳日）
const buildCustomTimestamp = (dateStr) => {
  if (!dateStr) return new Date().toISOString();
  const now = new Date();
  const [y, m, d] = dateStr.split('-').map(Number);
  const customDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
  return customDate.toISOString();
};

// 初始化並校準會員的分店子錢包（向下相容舊會員與手動調整）
const normalizeBranchBalances = (userData, fallbackBranch) => {
  const totalBal = roundMoney(userData.tDollarBalance || 0);
  let bb = {};
  Object.entries(userData.branchBalances || {}).forEach(([b, v]) => {
    const num = roundMoney(v);
    if (num > 0) bb[b] = num;
  });

  const originBranch = (userData.branch && userData.branch !== 'ALL') ? userData.branch : fallbackBranch;
  const currentSum = roundMoney(Object.values(bb).reduce((acc, v) => acc + v, 0));

  if (Object.keys(bb).length === 0 && totalBal > 0) {
    bb[originBranch] = totalBal;
  } else if (currentSum !== totalBal) {
    const diff = roundMoney(totalBal - currentSum);
    bb[originBranch] = Math.max(0, roundMoney((bb[originBranch] || 0) + diff));
  }
  return bb;
};

export default function SmartPOS() {
  const router = useRouter();
  const [currentUserRole, setCurrentUserRole] = useState(null);
  const [currentUserName, setCurrentUserName] = useState('');
  const [currentUserBranch, setCurrentUserBranch] = useState(''); 
  const [branches, setBranches] = useState([]);
  const [currentBranch, setCurrentBranch] = useState('');
  const [showBranchModal, setShowBranchModal] = useState(false);

  const [activeSessions, setActiveSessions] = useState([]); 
  const [appointments, setAppointments] = useState([]); 
  
  const [rawStaff, setRawStaff] = useState([]); 
  const [services, setServices] = useState([]); 
  const [tiers, setTiers] = useState([]); 
  const [packages, setPackages] = useState([]); 
  // 預設採用 $100 = 1 T-Point，若後台 global_config 有設定則自動覆蓋
  const [globalSettings, setGlobalSettings] = useState({ validityDays: 365, dollarsPerPoint: 100 }); 
  
  const [rawCategories, setRawCategories] = useState([]);

  const [phone, setPhone] = useState('+852');
  const [walkInStylist, setWalkInStylist] = useState('');
  const [walkInService, setWalkInService] = useState('');

  const [checkoutSession, setCheckoutSession] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  
  const [cart, setCart] = useState([]);
  const [addItemMode, setAddItemMode] = useState('pay'); 
  
  const [selectedCategory, setSelectedCategory] = useState('全部');
  const [newItemStylist, setNewItemStylist] = useState('');

  const [customHistoryDate, setCustomHistoryDate] = useState('');
  const [usePoints, setUsePoints] = useState('');
  const [checkoutPaymentMethod, setCheckoutPaymentMethod] = useState('t_dollar');

  const [showTopUpModal, setShowTopUpModal] = useState(false);
  const [topUpPhone, setTopUpPhone] = useState('+852');
  const [topUpUser, setTopUpUser] = useState(null);
  const [topUpTab, setTopUpTab] = useState('tdollar'); 
  const [topUpForm, setTopUpForm] = useState({ amount: '', paymentMethod: 'Cash', packageId: '' });
  const [customTopUpDate, setCustomTopUpDate] = useState(''); // 增值/售票補單自訂日期

  const [numpadConfig, setNumpadConfig] = useState({ isOpen: false, title: '', value: '', onConfirm: null, isPhone: false });
  const [selectorConfig, setSelectorConfig] = useState({ isOpen: false, type: '', title: '', onSelect: null });
  
  const [serviceFilterTab, setServiceFilterTab] = useState('全部');
  const [historyModal, setHistoryModal] = useState({ isOpen: false, logs: [], loading: false });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => { 
      if (!user) {
        router.push('/login'); 
      } else {
        try {
          const docSnap = await getDoc(doc(db, 'users', user.uid));
          if (docSnap.exists()) {
              const uData = docSnap.data();
              setCurrentUserRole(uData.role);
              setCurrentUserName(uData.name || uData.email || 'Staff');
              const branch = uData.branch || 'ALL';
              setCurrentUserBranch(branch);

              if (['staff', 'manager'].includes(uData.role) && branch !== 'ALL') {
                  setCurrentBranch(branch);
                  localStorage.setItem('pos_branch', branch);
              } else {
                  const savedBranch = localStorage.getItem('pos_branch');
                  if (savedBranch) setCurrentBranch(savedBranch);
              }
          }
        } catch(e) { console.error(e); }
      }
    });
    
    const unsubActive = onSnapshot(collection(db, "active_sessions"), (snap) => {
      setActiveSessions(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });

    const today = new Date().toISOString().split('T')[0];
    const qApp = query(collection(db, "appointments"), where("date", "==", today), where("status", "==", "pending"));
    const unsubApp = onSnapshot(qApp, (snap) => {
      setAppointments(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });

    fetchBasicData();
    return () => { unsubscribe(); unsubActive(); unsubApp(); };
  }, []);

  const fetchBasicData = async () => {
    const safeGet = async (colName) => {
      try { return await getDocs(collection(db, colName)); } 
      catch (e) { return { docs: [] }; }
    };

    const [sSnap, svSnap, tSnap, pSnap, setSnap, bSnap, cSnap] = await Promise.all([
      safeGet('staff'), safeGet('services'), safeGet('tiers'), safeGet('packages'), safeGet('settings'), safeGet('branches'), safeGet('categories')
    ]);
    
    const branchList = bSnap.docs.map(d => d.data().name);
    setBranches(branchList);
    if (!localStorage.getItem('pos_branch') && branchList.length > 0 && currentUserBranch === 'ALL') {
      setShowBranchModal(true);
    }

    let suspendedNames = [];
    try {
        const staffQ = query(collection(db, 'users'), where('role', 'in', ['staff', 'manager', 'admin']));
        const staffUserSnap = await getDocs(staffQ);
        suspendedNames = staffUserSnap.docs
            .map(d => d.data())
            .filter(u => u.status === 'suspended' && u.name)
            .map(u => u.name);
    } catch (e) { 
        console.error(e); 
    }

    const activeStaff = sSnap.docs.map(d => d.data()).filter(s => !suspendedNames.includes(s.name));
    setRawStaff(activeStaff);

    const svData = svSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const pkData = pSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    setServices([...svData, ...pkData]); 
    setPackages(pkData); 
    
    const tData = tSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    tData.sort((a, b) => Number(b.threshold) - Number(a.threshold)); 
    setTiers(tData);

    const settingsDoc = setSnap.docs.find(d => d.id === 'global_config');
    if (settingsDoc) {
      const sData = settingsDoc.data();
      setGlobalSettings({
        validityDays: Number(sData.validityDays) || 365,
        dollarsPerPoint: Number(sData.dollarsPerPoint) > 0 ? Number(sData.dollarsPerPoint) : 100
      });
    }

    const catData = cSnap.docs ? cSnap.docs.map(d => d.data()) : [];
    setRawCategories(catData);
  };

  const handleSignOut = async () => {
    if(!window.confirm("確定要登出並清除這台裝置的權限嗎？")) return;
    try {
      await signOut(auth);
      localStorage.removeItem('pos_branch'); 
      setCurrentUserRole(null);
      router.push('/login');
    } catch(e) { toast.error("登出失敗"); }
  };

  const selectBranch = (branchName) => {
    setCurrentBranch(branchName);
    localStorage.setItem('pos_branch', branchName);
    setShowBranchModal(false);
    toast.success(`已切換至 ${branchName} 收銀模式`);
  };

  const displayStaff = [...new Set(rawStaff.filter(s => s.branch === currentBranch || s.branch === 'ALL').map(s => s.name))].filter(Boolean);
  const dedicatedAssistants = [...new Set(rawStaff.filter(s => (s.branch === currentBranch || s.branch === 'ALL') && s.isAssistant).map(s => s.name))].filter(Boolean);
  const otherStylists = displayStaff.filter(name => !dedicatedAssistants.includes(name));

  const displayServices = services
    .filter(s => !s.branch || s.branch === 'ALL' || s.branch === currentBranch)
    .sort((a, b) => (Number(b.sortWeight) || 0) - (Number(a.sortWeight) || 0));
    
  const displayPackages = packages
    .filter(p => !p.branch || p.branch === 'ALL' || p.branch === currentBranch)
    .sort((a, b) => (Number(b.sortWeight) || 0) - (Number(a.sortWeight) || 0));

  const uniqueServiceCategories = [...new Set(displayServices.map(s => s.category || '未分類'))];
  const sortedUniqueCategories = uniqueServiceCategories.sort((a, b) => {
    if (a === '未分類') return 1; 
    if (b === '未分類') return -1;
    const catA = rawCategories.find(c => c.name === a);
    const catB = rawCategories.find(c => c.name === b);
    const weightA = catA ? (Number(catA.sortWeight) || 0) : 0;
    const weightB = catB ? (Number(catB.sortWeight) || 0) : 0;
    return weightB - weightA; 
  });
  const availableCategories = ['全部', ...sortedUniqueCategories];

  const displaySessions = activeSessions.filter(s => s.branch === currentBranch || !s.branch);
  const displayAppointments = appointments.filter(a => a.branch === currentBranch || !a.branch);

  const handleKeyDown = (e) => { if (e.key === 'Enter') { e.preventDefault(); handleCheckIn(phone); } };

  const handleCheckIn = async (phoneNum, bookingData = null, isAnonymous = false) => {
    if (!currentBranch) return toast.error("請先選擇營業門市");

    let formattedPhone = phoneNum;
    
    if (isAnonymous) {
       formattedPhone = "Walk-in (無提供電話)";
    } else {
       if (!phoneNum || phoneNum.length < 8) return toast.error("請輸入有效電話，或點擊下方「不留電話」按鈕");
       formattedPhone = phoneNum.startsWith('+') ? phoneNum : `+852${phoneNum}`;
    }

    if (!bookingData && (!walkInStylist || !walkInService)) return toast.error("請選擇髮型師與服務項目");

    try {
      await addDoc(collection(db, "active_sessions"), {
        phoneNumber: formattedPhone, 
        stylist: bookingData?.stylist || walkInStylist, 
        service: bookingData?.service || walkInService, 
        startTime: new Date().toISOString(), 
        bookingId: bookingData?.id || null, 
        branch: currentBranch 
      });
      if (bookingData?.id) { 
        const appRef = doc(db, "appointments", bookingData.id); 
        await runTransaction(db, async (tx) => { tx.update(appRef, { status: "checked-in" }); }); 
      }
      toast.success(`${formattedPhone} 已入店服務`);
      
      setPhone('+852'); 
      setWalkInStylist(''); 
      setWalkInService('');
    } catch (e) { 
      toast.error("報到失敗"); 
    }
  };

  const openCheckout = async (session) => {
    const toastId = toast.loading("正在載入結帳單...");
    try {
      let uData = { discount: 1, tier: '非會員 (Walk-in)', tDollarBalance: 0, packageBalances: {}, name: '', points: 0, branch: 'ALL' };
      let userId = null;

      if (session.phoneNumber !== "Walk-in (無提供電話)") {
          const searchPhones = [
              session.phoneNumber,
              session.phoneNumber.startsWith('+852') ? session.phoneNumber.replace('+852', '') : `+852${session.phoneNumber}`
          ];
          
          const q1 = query(collection(db, "users"), where("phoneNumber", "==", searchPhones[0]));
          let userSnap = await getDocs(q1);

          if (userSnap.empty && searchPhones[1]) {
             const q2 = query(collection(db, "users"), where("phoneNumber", "==", searchPhones[1]));
             userSnap = await getDocs(q2);
          }

          if (!userSnap.empty) {
              uData = userSnap.docs[0].data();
              userId = userSnap.docs[0].id;
          }
      }

      const serviceItem = services.find(s => s.name === session.service);
      const originalPrice = serviceItem ? Number(serviceItem.price) : 0;
      const discountRate = Number(uData.discount) || 1;
      const finalPrice = Math.round(originalPrice * discountRate);

      setCheckoutSession({
        ...session, 
        discountRate, 
        tier: uData.tier || '基本會員', 
        balance: uData.tDollarBalance || 0, 
        points: uData.points || 0, 
        userId: userId, 
        packageBalances: uData.packageBalances || {},
        customerName: uData.name || '',
        customerBranch: uData.branch || 'ALL' 
      });

      setCart([{ id: Date.now().toString(), type: 'pay', name: session.service, stylist: session.stylist, originalPrice, finalPrice, grids: 0 }]);
      setAddItemMode('pay'); 
      setNewItemStylist(''); 
      setSelectedCategory('全部');
      setCustomHistoryDate(''); 
      setUsePoints(''); 
      setCheckoutPaymentMethod('t_dollar'); 
      toast.dismiss(toastId);
    } catch (error) { toast.error("讀取帳單失敗", { id: toastId }); }
  };

  const handleQuickAddService = (itemName, price) => {
    const itemStylist = newItemStylist || checkoutSession.stylist; 
    const orig = Number(price);
    const fin = Math.round(orig * checkoutSession.discountRate);
    setCart([...cart, { id: Date.now().toString() + Math.random(), type: 'pay', name: itemName, stylist: itemStylist, originalPrice: orig, finalPrice: fin, grids: 0 }]);
    toast.success(`✅ 已加入：${itemName}`);
  };

  const handleQuickAddDeduct = (itemName) => {
    openNumpad(`輸入扣除格數 - ${itemName}`, 1, (val) => {
      const grids = Number(val) || 1;
      const itemStylist = newItemStylist || checkoutSession.stylist;
      setCart(prev => [...prev, { id: Date.now().toString() + Math.random(), type: 'deduct', name: itemName, stylist: itemStylist, originalPrice: 0, finalPrice: 0, grids: grids }]);
      toast.success(`🎫 已準備扣除：${itemName} (${grids}格)`);
    });
  };

  const removeFromCart = (id) => setCart(cart.filter(item => item.id !== id));

  const updateCartItemPrice = (id, newPrice) => {
    setCart(cart.map(item => item.id === id ? { ...item, finalPrice: newPrice } : item));
  };

  const processSettlement = async (e) => {
    e.preventDefault();
    if (!currentBranch) return toast.error("系統錯誤：未綁定門市");
    if (cart.length === 0) return toast.error("購物車不能為空");

    setIsProcessing(true);
    const toastId = toast.loading('綜合結帳處理中...');
    
    let totalPay = 0; let deductMap = {}; 
    cart.forEach(item => {
      if (item.type === 'pay') totalPay = roundMoney(totalPay + Number(item.finalPrice || 0));
      if (item.type === 'deduct') deductMap[item.name] = (deductMap[item.name] || 0) + item.grids;
    });

    const pointsDeducted = roundMoney(Number(usePoints) || 0);
    const finalCashToPay = roundMoney(totalPay - pointsDeducted);

    if (pointsDeducted > (checkoutSession.points || 0)) {
       setIsProcessing(false);
       return toast.error("可用積分不足！", { id: toastId });
    }
    if (finalCashToPay < 0) {
       setIsProcessing(false);
       return toast.error("抵扣積分不能超過總金額！", { id: toastId });
    }

    const finalTimestamp = buildCustomTimestamp(customHistoryDate);
    const operator = currentUserName || currentUserRole || 'Staff';
    const pointRate = Number(globalSettings.dollarsPerPoint) > 0 ? Number(globalSettings.dollarsPerPoint) : 100;

    try {
      if (checkoutSession.userId) {
        const userRef = doc(db, "users", checkoutSession.userId);
        await runTransaction(db, async (tx) => {
          const uDoc = await tx.get(userRef);
          const currentData = uDoc.data();

          let finalTDollarBal = roundMoney(currentData.tDollarBalance || 0);
          let finalPointsBal = roundMoney(currentData.points || 0);
          let branchBalances = normalizeBranchBalances(currentData, currentBranch);
          let userUpdatePayload = {};

          // 規則 1：建立扣款優先順序 [原開戶店(若非本店) -> 其他分店 -> 消費本店]
          const originBranch = (currentData.branch && currentData.branch !== 'ALL') ? currentData.branch : currentBranch;
          const otherBranches = Object.keys(branchBalances)
            .filter(b => b !== currentBranch && b !== originBranch)
            .sort((a, b) => a.localeCompare(b, 'zh-HK'));
          const deductOrder = [];
          if (originBranch !== currentBranch) deductOrder.push(originBranch);
          deductOrder.push(...otherBranches);
          deductOrder.push(currentBranch);

          let earnedCashPts = 0;
          if (finalCashToPay > 0) {
            if (checkoutPaymentMethod === 't_dollar') {
               finalTDollarBal = roundMoney(finalTDollarBal - finalCashToPay);
               if (finalTDollarBal < 0) throw new Error(`T-Dollar 餘額不足！當前僅剩 $${currentData.tDollarBalance || 0}`);
               userUpdatePayload.tDollarBalance = finalTDollarBal;
            } else {
               // 依動態比例換算賺取積分（例如 $100 = 1分，無條件捨去取整數）
               earnedCashPts = Math.floor(finalCashToPay / pointRate);
               finalPointsBal = roundMoney(finalPointsBal + earnedCashPts);
               userUpdatePayload.points = finalPointsBal;
            }
          }

          if (pointsDeducted > 0) {
            finalPointsBal = roundMoney(finalPointsBal - pointsDeducted);
            userUpdatePayload.points = finalPointsBal;
          }

          let newPackageBalances = { ...(currentData.packageBalances || {}) };
          
          for (const [pkgName, grids] of Object.entries(deductMap)) {
            const currentGrids = newPackageBalances[pkgName] || 0;
            if (currentGrids < grids) throw new Error(`套票【${pkgName}】格數不足！剩餘 ${currentGrids} 格`);
            newPackageBalances[pkgName] = currentGrids - grids;
          }
          
          let hasPackageBuy = false;
          cart.forEach(item => {
             if (item.type === 'pay') {
                 const pkg = packages.find(p => p.name === item.name);
                 if (pkg) {
                     newPackageBalances[pkg.name] = (newPackageBalances[pkg.name] || 0) + Number(pkg.quantity);
                     hasPackageBuy = true;
                 }
             }
          });

          if (Object.keys(deductMap).length > 0 || hasPackageBuy) {
             userUpdatePayload.packageBalances = newPackageBalances;
          }

          // 逐項扣除分店子錢包並記錄 deductedBreakdown
          let remainingPointsToApply = pointsDeducted;
          let cashPtsRecorded = false;

          cart.forEach(item => {
             const newTxRef = doc(collection(db, "transactions"));
             if (item.type === 'pay') {
               const isCashPayment = checkoutPaymentMethod === 'cash' && finalCashToPay > 0;
               let itemBreakdown = {};

               if (!isCashPayment && finalCashToPay > 0) {
                 let needToDeduct = roundMoney(item.finalPrice);
                 if (remainingPointsToApply > 0) {
                   const ptsUsed = Math.min(needToDeduct, remainingPointsToApply);
                   needToDeduct = roundMoney(needToDeduct - ptsUsed);
                   remainingPointsToApply = roundMoney(remainingPointsToApply - ptsUsed);
                 }

                 for (const b of deductOrder) {
                   if (needToDeduct <= 0) break;
                   const avail = roundMoney(branchBalances[b] || 0);
                   if (avail > 0) {
                     const take = Math.min(avail, needToDeduct);
                     branchBalances[b] = roundMoney(avail - take);
                     itemBreakdown[b] = roundMoney((itemBreakdown[b] || 0) + take);
                     needToDeduct = roundMoney(needToDeduct - take);
                   }
                 }
               }

               // 將整單現金結帳獲得的積分紀錄於第一筆 member_cash 單據，供日後盤點稽核
               const txPointsAdded = (isCashPayment && !cashPtsRecorded) ? earnedCashPts : 0;
               if (isCashPayment) cashPtsRecorded = true;

               tx.set(newTxRef, {
                 branch: currentBranch,
                 userId: userRef.id,
                 phoneNumber: checkoutSession.phoneNumber,
                 amount: roundMoney(item.finalPrice),
                 originalAmount: roundMoney(item.originalPrice),
                 discountRate: checkoutSession.discountRate,
                 service: item.name,
                 stylist: item.stylist,
                 type: isCashPayment ? "member_cash" : "deduct",
                 ...(isCashPayment ? { pointsAdded: txPointsAdded } : {}),
                 ...(Object.keys(itemBreakdown).length > 0 ? { deductedBreakdown: itemBreakdown } : {}),
                 balanceAfter: finalTDollarBal,
                 operatorName: operator,
                 timestamp: finalTimestamp,
                 pointsUsed: pointsDeducted > 0
               });
             } else if (item.type === 'deduct') {
               tx.set(newTxRef, {
                 branch: currentBranch,
                 userId: userRef.id,
                 phoneNumber: checkoutSession.phoneNumber,
                 amount: 0,
                 service: item.name,
                 stylist: item.stylist,
                 type: "deduct_package",
                 packageName: item.name,
                 deductedGrids: item.grids,
                 balanceAfter: finalTDollarBal,
                 operatorName: operator,
                 timestamp: finalTimestamp
               });
             } else if (item.type === 'assistant') {
               tx.set(newTxRef, {
                 branch: currentBranch,
                 userId: userRef.id,
                 phoneNumber: checkoutSession.phoneNumber,
                 amount: 0,
                 bonusAmount: roundMoney(item.bonus),
                 service: '助手服務',
                 stylist: item.stylist,
                 type: "assistant_bonus",
                 operatorName: operator,
                 timestamp: finalTimestamp
               });
             }
          });

          if (checkoutPaymentMethod === 't_dollar' && finalCashToPay > 0) {
            userUpdatePayload.branchBalances = branchBalances;

            // 自動轉移會籍邏輯：若原歸屬門店餘額已歸零，自動轉移至尚有餘額的分店
            const currentOrigin = currentData.branch;
            if (currentOrigin && currentOrigin !== 'ALL' && roundMoney(branchBalances[currentOrigin] || 0) <= 0) {
              if (roundMoney(branchBalances[currentBranch] || 0) > 0) {
                userUpdatePayload.branch = currentBranch;
              } else {
                const nextActiveBranch = Object.keys(branchBalances).find(b => roundMoney(branchBalances[b]) > 0);
                if (nextActiveBranch) {
                  userUpdatePayload.branch = nextActiveBranch;
                }
              }
            }
          }

          if (Object.keys(userUpdatePayload).length > 0) {
             tx.update(userRef, userUpdatePayload);
          }
          
          if (pointsDeducted > 0) {
             tx.set(doc(collection(db, "transactions")), {
               branch: currentBranch,
               userId: userRef.id,
               phoneNumber: checkoutSession.phoneNumber,
               amount: 0,
               pointsDeducted: pointsDeducted,
               service: 'T-Point 折抵現金',
               type: "deduct_points",
               balanceAfter: finalTDollarBal,
               operatorName: operator,
               timestamp: finalTimestamp
             });
          }

          tx.delete(doc(db, "active_sessions", checkoutSession.id));
        });
      } else {
        let hasPackageBuy = cart.some(item => item.type === 'pay' && packages.find(p => p.name === item.name));
        if (Object.keys(deductMap).length > 0 || hasPackageBuy) {
           setIsProcessing(false);
           return toast.error("非會員無法購買或扣除套票，請先替客人建立檔案！");
        }

        await runTransaction(db, async (tx) => {
          cart.forEach(item => {
            const newTxRef = doc(collection(db, "transactions"));
            if (item.type === 'pay') {
              tx.set(newTxRef, {
                branch: currentBranch,
                phoneNumber: checkoutSession.phoneNumber,
                amount: roundMoney(item.finalPrice),
                service: item.name,
                stylist: item.stylist,
                type: "walkin_cash",
                operatorName: operator,
                timestamp: finalTimestamp
              });
            } else if (item.type === 'assistant') {
              tx.set(newTxRef, {
                branch: currentBranch,
                phoneNumber: checkoutSession.phoneNumber,
                amount: 0,
                bonusAmount: roundMoney(item.bonus),
                service: '助手服務',
                stylist: item.stylist,
                type: "assistant_bonus",
                operatorName: operator,
                timestamp: finalTimestamp
              });
            }
          });
          tx.delete(doc(db, "active_sessions", checkoutSession.id));
        });
      }

      toast.success(customHistoryDate ? "補單結帳完成！" : "結帳完成，業績已分發！", { id: toastId });
      setCheckoutSession(null);
    } catch (e) { toast.error(e.message, { id: toastId }); } finally { setIsProcessing(false); }
  };

  const cancelSession = async (sessionId) => {
    if (!window.confirm("確定要取消此服務嗎？\n這將會直接釋放髮型師，且不會扣除客人任何款項。")) return;
    try { await deleteDoc(doc(db, "active_sessions", sessionId)); toast.success("服務已取消"); } catch (e) { toast.error("取消失敗"); }
  };

  const searchTopUpUser = async () => {
    if(!topUpPhone) return;
    let searchPhones = [
        topUpPhone,
        topUpPhone.startsWith('+852') ? topUpPhone.replace('+852', '') : `+852${topUpPhone}`
    ];
    
    const q1 = query(collection(db, "users"), where("phoneNumber", "==", searchPhones[0]));
    let snap = await getDocs(q1);

    if (snap.empty && searchPhones[1]) {
       const q2 = query(collection(db, "users"), where("phoneNumber", "==", searchPhones[1]));
       snap = await getDocs(q2);
    }

    if (!snap.empty) setTopUpUser({ id: snap.docs[0].id, ...snap.docs[0].data() }); 
    else toast.error("找不到此會員");
  };

  const fetchPackageHistory = async (userId) => {
    setHistoryModal({ isOpen: true, logs: [], loading: true });
    try {
      const q = query(collection(db, "transactions"), where("userId", "==", userId), where("type", "==", "deduct_package"));
      const snap = await getDocs(q);
      const logs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      setHistoryModal({ isOpen: true, logs, loading: false });
    } catch (e) {
      toast.error("讀取核銷紀錄失敗");
      setHistoryModal({ isOpen: false, logs: [], loading: false });
    }
  };

  const handleStoreAction = async (e) => {
    e.preventDefault();
    if (!currentBranch) return toast.error("系統錯誤：未綁定門市");
    if (!topUpUser) return;
    const operator = currentUserName || currentUserRole || 'Staff';
    const pointRate = Number(globalSettings.dollarsPerPoint) > 0 ? Number(globalSettings.dollarsPerPoint) : 100;

    // 支援補單自訂日期（到期日亦以該交易日為基準往後推算）
    const actionTimestamp = buildCustomTimestamp(customTopUpDate);
    const baseTimeMs = new Date(actionTimestamp).getTime();
    const newExpiry = new Date(baseTimeMs + globalSettings.validityDays * 24 * 60 * 60 * 1000).toISOString();

    try {
      const userRef = doc(db, 'users', topUpUser.id);

      if (topUpTab === 'tdollar') {
        if (!topUpForm.amount || isNaN(topUpForm.amount) || topUpForm.amount <= 0) return toast.error("請輸入有效充值金額");
        const paidHKD = roundMoney(topUpForm.amount);
        const newTotalTopUp = roundMoney((topUpUser.totalTopUp || 0) + paidHKD);
        
        let newTier = { name: '基本會員 (Basic)', discount: 1, upgradeBonus: 0, giftPackageName: '' };
        for (const t of tiers) { if (newTotalTopUp >= Number(t.threshold)) { newTier = t; break; } }

        let upgradeBonus = 0; let giftPkgName = ''; let giftPkgGrids = 0;
        if (newTier.name !== (topUpUser.tier || '基本會員 (Basic)') && newTier.name !== '基本會員 (Basic)') {
            upgradeBonus = Number(newTier.upgradeBonus) || 0;
            if (newTier.giftPackageName) { giftPkgName = newTier.giftPackageName; const pkgData = packages.find(p => p.name === giftPkgName); if (pkgData) giftPkgGrids = Number(pkgData.quantity); }
        }

        // 依動態比例換算賺取積分（例如 $100 = 1分）
        const baseEarnedPts = Math.floor(paidHKD / pointRate);
        const totalPointsToAdd = roundMoney(baseEarnedPts + upgradeBonus);

        const dateNotice = customTopUpDate ? `\n📅 補單日期：${customTopUpDate}` : '';
        if (!window.confirm(`確認收取 ${topUpForm.paymentMethod} $${paidHKD}？${dateNotice}\n\n獲得積分：+${totalPointsToAdd} 分\n結算後等級：${newTier.name} (${newTier.discount * 10} 折)`)) return;

        await runTransaction(db, async (transaction) => {
          const userDoc = await transaction.get(userRef);
          const uData = userDoc.data();
          const newBalance = roundMoney((uData.tDollarBalance || 0) + paidHKD);
          const newPoints = roundMoney((uData.points || 0) + totalPointsToAdd);
          let newPackageBalances = uData.packageBalances || {};
          if (giftPkgGrids > 0) newPackageBalances = { ...newPackageBalances, [giftPkgName]: (newPackageBalances[giftPkgName] || 0) + giftPkgGrids };

          // 同步更新分店子錢包：儲值歸入當前收款分店
          let branchBalances = normalizeBranchBalances(uData, currentBranch);
          branchBalances[currentBranch] = roundMoney((branchBalances[currentBranch] || 0) + paidHKD);

          // 自動轉移會籍邏輯：若原歸屬門店已無餘額，儲值後直接將會員歸屬轉為當前儲值門店
          let updatedBranch = uData.branch || currentBranch;
          if (updatedBranch !== 'ALL' && roundMoney(branchBalances[updatedBranch] || 0) <= 0) {
            updatedBranch = currentBranch;
          }

          transaction.update(userRef, {
            tDollarBalance: newBalance,
            branchBalances: branchBalances,
            branch: updatedBranch,
            points: newPoints,
            totalTopUp: newTotalTopUp,
            tier: newTier.name,
            discount: newTier.discount,
            tDollarExpiry: newExpiry,
            packageBalances: newPackageBalances,
            status: 'active'
          });
          transaction.set(doc(collection(db, "transactions")), {
            branch: currentBranch,
            userId: topUpUser.id,
            phoneNumber: topUpUser.phoneNumber,
            type: "topup",
            tDollarAdded: paidHKD,
            balanceAfter: newBalance,
            pointsAdded: totalPointsToAdd,
            upgradeBonusAdded: upgradeBonus,
            giftPackageAdded: giftPkgName,
            amountPaidHKD: paidHKD,
            paymentMethod: topUpForm.paymentMethod,
            operatorName: operator,
            timestamp: actionTimestamp
          });
        });
        toast.success(customTopUpDate ? `補單增值成功 (${customTopUpDate})！` : `增值成功！已將客人升級至 ${newTier.name}`);

      } else if (topUpTab === 'package') {
        const pkg = packages.find(p => p.id === topUpForm.packageId);
        if (!pkg) return toast.error("請選擇套票");
        const paidHKD = roundMoney(pkg.price);
        const dateNotice = customTopUpDate ? `\n📅 補單日期：${customTopUpDate}` : '';
        if (!window.confirm(`確認收取 ${topUpForm.paymentMethod} $${paidHKD} 售出【${pkg.name}】？${dateNotice}`)) return;

        await runTransaction(db, async (transaction) => {
          const userDoc = await transaction.get(userRef);
          const currentPkgs = userDoc.data().packageBalances || {};
          const currentTDollarBal = roundMoney(userDoc.data().tDollarBalance || 0);
          const newQuantity = (currentPkgs[pkg.name] || 0) + Number(pkg.quantity);
          transaction.update(userRef, { packageBalances: { ...currentPkgs, [pkg.name]: newQuantity }, tDollarExpiry: newExpiry });
          transaction.set(doc(collection(db, "transactions")), {
            branch: currentBranch,
            userId: topUpUser.id,
            phoneNumber: topUpUser.phoneNumber,
            type: "buy_package",
            packageName: pkg.name,
            gridsAdded: pkg.quantity,
            amountPaidHKD: paidHKD,
            balanceAfter: currentTDollarBal,
            paymentMethod: topUpForm.paymentMethod,
            operatorName: operator,
            timestamp: actionTimestamp
          });
        });
        toast.success(customTopUpDate ? `補單售出套票成功 (${customTopUpDate})！` : `成功售出套票：${pkg.name}`);
      } else if (topUpTab === 'admin_adjust_pkg') {
        const pkg = packages.find(p => p.id === topUpForm.packageId);
        if (!pkg) return toast.error("請選擇套票");
        const newGrids = Number(topUpForm.amount);
        if (newGrids < 0) return toast.error("次數不能小於 0");
        
        if (!window.confirm(`【系統無痕調整】\n確認將 ${topUpUser.name || topUpUser.phoneNumber} 的【${pkg.name}】次數設定為 ${newGrids} 次？\n(此操作不會產生財務流水業績)`)) return;

        await runTransaction(db, async (transaction) => {
            const userDoc = await transaction.get(userRef);
            const currentPkgs = userDoc.data().packageBalances || {};
            transaction.update(userRef, { packageBalances: { ...currentPkgs, [pkg.name]: newGrids } });
            transaction.set(doc(collection(db, "audit_logs")), {
                module: "pos_adjustment",
                action: "admin_adjust_package",
                branch: currentBranch,
                userId: topUpUser.id,
                customerPhone: topUpUser.phoneNumber,
                packageName: pkg.name,
                oldGrids: currentPkgs[pkg.name] || 0,
                newGrids: newGrids,
                timestamp: new Date().toISOString(),
                adminName: operator
            });
        });
        toast.success(`套票次數已靜默修正為 ${newGrids} 次！`);
      }
      setShowTopUpModal(false); setTopUpUser(null); setTopUpPhone('+852'); setTopUpForm({ amount: '', paymentMethod: 'Cash', packageId: '' }); setCustomTopUpDate('');
    } catch (error) { toast.error("操作失敗"); }
  };

  const openNumpad = (title, initialValue, onConfirm, isPhone = false) => {
    setNumpadConfig({ isOpen: true, title, value: initialValue.toString(), onConfirm, isPhone });
  };

  const handleKeypadPress = (key, stateValue, setState) => {
    if (key === 'C') { setState(stateValue.length > 4 ? stateValue.slice(0, -1) : '+852'); } 
    else { setState(stateValue + key); }
  };

  const openSmartSelector = (type, title, onSelect) => {
    setSelectorConfig({ isOpen: true, type, title, onSelect });
  };

  return (
    <div className="bg-[#080808] min-h-screen text-gray-200 p-6 font-sans">
      <Toaster position="top-right" />

      {numpadConfig.isOpen && (
        <div className="fixed inset-0 bg-black/95 z-[300] flex items-center justify-center p-6 backdrop-blur-md">
          <div className="bg-[#121212] w-full max-w-sm rounded-[40px] p-8 border border-[#D4AF37]/30 shadow-[0_0_50px_rgba(212,175,55,0.2)] flex flex-col animate-fade-in">
            <div className="flex justify-between items-center mb-6">
              <h3 className="text-[#D4AF37] font-bold tracking-widest uppercase text-xs">{numpadConfig.title}</h3>
              <button onClick={() => setNumpadConfig({...numpadConfig, isOpen: false})} className="text-gray-500 hover:text-white"><i className="fa-solid fa-xmark text-2xl"></i></button>
            </div>
            
            <div className="bg-black border border-white/10 rounded-2xl p-6 mb-8 text-right text-4xl font-black text-white tracking-tighter h-20 flex items-center justify-end overflow-hidden shadow-inner">
              {numpadConfig.value || <span className="text-gray-700">0</span>}
            </div>
            
            <div className="grid grid-cols-3 gap-3 mb-4">
              {['1','2','3','4','5','6','7','8','9', numpadConfig.isPhone ? '+' : '.', '0', 'Del'].map(key => (
                <button 
                  key={key} 
                  onClick={() => {
                    if (key === 'Del') setNumpadConfig(prev => ({...prev, value: prev.value.slice(0, -1)}));
                    else setNumpadConfig(prev => ({...prev, value: prev.value + key}));
                  }} 
                  className="bg-white/5 hover:bg-[#D4AF37] hover:text-black text-white font-bold py-6 rounded-2xl text-2xl transition-all active:scale-95 shadow-lg border border-white/5"
                >
                  {key === 'Del' ? <i className="fa-solid fa-delete-left text-red-400"></i> : key}
                </button>
              ))}
            </div>
            
            <div className="grid grid-cols-2 gap-3 mt-2">
              <button onClick={() => setNumpadConfig(prev => ({...prev, value: numpadConfig.isPhone ? '+852' : ''}))} className="bg-gray-800 text-white font-bold py-5 rounded-2xl active:scale-95 transition-all text-sm tracking-widest uppercase">清除</button>
              <button onClick={() => { numpadConfig.onConfirm(numpadConfig.value); setNumpadConfig({...numpadConfig, isOpen: false}); }} className="bg-[#D4AF37] text-black font-black py-5 rounded-2xl active:scale-95 transition-all text-sm tracking-widest uppercase shadow-[0_0_15px_rgba(212,175,55,0.4)]">確認</button>
            </div>
          </div>
        </div>
      )}

      {selectorConfig.isOpen && (
        <div className="fixed inset-0 z-[400] flex items-end sm:items-center justify-center bg-black/90 backdrop-blur-sm p-0 sm:p-6 transition-opacity">
          <div className="bg-[#121212] w-full max-w-3xl rounded-t-[40px] sm:rounded-[40px] p-8 border border-white/10 shadow-2xl flex flex-col max-h-[85vh] animate-slide-up">
            <div className="flex justify-between items-center mb-6 border-b border-white/10 pb-4 shrink-0">
              <h3 className="text-xl font-black text-white tracking-widest uppercase flex items-center gap-3">
                {selectorConfig.type === 'stylist' ? <i className="fa-solid fa-scissors text-[#D4AF37]"></i> : <i className="fa-solid fa-spa text-[#D4AF37]"></i>}
                {selectorConfig.title}
              </h3>
              <button onClick={() => setSelectorConfig({...selectorConfig, isOpen: false})} className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/20 text-gray-400 hover:text-white transition-colors"><i className="fa-solid fa-xmark"></i></button>
            </div>

            {selectorConfig.type === 'service' && (
              <div className="flex gap-2 overflow-x-auto custom-scrollbar pb-3 mb-4 shrink-0 border-b border-white/5">
                 {availableCategories.map(cat => (
                   <button 
                     key={cat} 
                     onClick={() => setServiceFilterTab(cat)} 
                     className={`shrink-0 px-6 py-2.5 rounded-full text-xs font-bold transition-colors border ${serviceFilterTab === cat ? 'bg-[#D4AF37] text-black border-[#D4AF37]' : 'bg-transparent text-gray-400 border-white/10 hover:border-white/30'}`}
                   >
                     {cat}
                   </button>
                 ))}
              </div>
            )}

            <div className="overflow-y-auto custom-scrollbar flex-1 pr-2">
               {selectorConfig.type === 'stylist' && (
                 <div className="col-span-2 md:col-span-3 space-y-6 pb-8">
                   
                   {otherStylists.length > 0 && (
                     <div>
                       <h4 className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mb-3 border-b border-white/10 pb-2">💇‍♂️ 負責設計師</h4>
                       <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                         {otherStylists.map(s => (
                           <button key={s} onClick={() => { selectorConfig.onSelect(s); setSelectorConfig({...selectorConfig, isOpen: false}); }} className="bg-[#1a1a1a] border border-white/5 hover:border-[#D4AF37] p-6 rounded-2xl text-center transition-all active:scale-95 shadow-lg group">
                             <div className="w-12 h-12 mx-auto bg-gray-800 text-gray-300 rounded-full flex items-center justify-center text-xl font-black mb-3 group-hover:bg-[#D4AF37] group-hover:text-black transition-colors">{s.charAt(0)}</div>
                             <span className="text-white font-bold tracking-widest">{s}</span>
                           </button>
                         ))}
                       </div>
                     </div>
                   )}

                   {dedicatedAssistants.length > 0 && (
                     <div>
                       <h4 className="text-[10px] text-yellow-500 font-bold uppercase tracking-widest mb-3 border-b border-white/10 pb-2">⭐ 專職助手</h4>
                       <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                         {dedicatedAssistants.map(s => (
                           <button key={s} onClick={() => { selectorConfig.onSelect(s); setSelectorConfig({...selectorConfig, isOpen: false}); }} className="bg-[#1a1a1a] border border-yellow-500/30 hover:border-yellow-400 p-6 rounded-2xl text-center transition-all active:scale-95 shadow-lg group">
                             <div className="w-12 h-12 mx-auto bg-yellow-500/10 text-yellow-500 rounded-full flex items-center justify-center text-xl font-black mb-3 group-hover:bg-yellow-500 group-hover:text-black transition-colors">{s.charAt(0)}</div>
                             <span className="text-white font-bold tracking-widest">{s}</span>
                           </button>
                         ))}
                       </div>
                     </div>
                   )}
                 </div>
               )}

               <div className="grid grid-cols-2 md:grid-cols-3 gap-3 pb-8">
                 {selectorConfig.type === 'service' && displayServices
                      .filter(s => serviceFilterTab === '全部' || (s.category || '未分類') === serviceFilterTab)
                      .map(s => (
                      <button 
                        key={s.id} 
                        onClick={() => { selectorConfig.onSelect(s); setSelectorConfig({...selectorConfig, isOpen: false}); }}
                        className="bg-[#1a1a1a] border border-white/5 hover:border-[#D4AF37] p-5 rounded-2xl text-left transition-all active:scale-95 shadow-lg flex flex-col justify-between min-h-[100px] group"
                      >
                      <span className="text-sm font-bold text-white leading-snug group-hover:text-[#D4AF37]">{s.name}</span>
                      <div className="mt-3 flex justify-between items-end">
                         <span className="text-[10px] bg-white/5 px-2 py-0.5 rounded text-gray-400 font-mono">{s.commissionCode}</span>
                         <span className="text-gray-300 font-mono font-black">${s.price}</span>
                      </div>
                    </button>
                  ))}
                  
                  {selectorConfig.type === 'package_deduct' && Object.entries(checkoutSession.packageBalances || {}).filter(([_, g]) => g > 0).map(([n, g]) => (
                     <button 
                       key={n} 
                       onClick={() => { selectorConfig.onSelect(n); setSelectorConfig({...selectorConfig, isOpen: false}); }} 
                       className="bg-purple-900/20 border border-purple-500/30 hover:border-purple-400 p-5 rounded-2xl text-left transition-all active:scale-95 flex flex-col justify-between min-h-[100px] shadow-lg group"
                     >
                        <span className="text-sm font-bold text-white leading-snug group-hover:text-purple-300">{n}</span>
                        <span className="text-purple-400 font-bold mt-2 text-xs bg-purple-500/20 w-fit px-2 py-0.5 rounded">剩餘 {g} 格</span>
                     </button>
                  ))}
               </div>
               
               {selectorConfig.type === 'service' && displayServices.filter(s => serviceFilterTab === '全部' || (s.category || '未分類') === serviceFilterTab).length === 0 && (
                 <div className="text-center py-10 text-gray-600 font-bold tracking-widest text-sm">此分類目前無服務項目</div>
               )}
            </div>
          </div>
        </div>
      )}

      {showBranchModal && (
        <div className="fixed inset-0 bg-black/95 z-[100] flex items-center justify-center p-6 backdrop-blur-md">
           <div className="bg-[#121212] w-full max-w-md rounded-[40px] p-10 border border-[#D4AF37]/50 shadow-[0_0_50px_rgba(212,175,55,0.2)] text-center animate-fade-in">
              <i className="fa-solid fa-store text-5xl text-[#D4AF37] mb-6"></i>
              <h2 className="text-2xl font-black text-white mb-2">請選擇營業門市</h2>
              <p className="text-sm text-gray-400 mb-8">此裝置的結帳與派單紀錄將歸屬於該門市</p>
              
              <div className="space-y-3">
                {branches.length === 0 ? (
                   <p className="text-red-400 font-bold text-sm bg-red-500/10 p-4 rounded-2xl">請先由老闆至 CMS 系統建立「門店資料」</p>
                ) : (
                  branches.map(b => (
                    <button key={b} onClick={() => selectBranch(b)} className="w-full bg-white/5 border border-white/10 hover:bg-[#D4AF37] hover:text-black hover:border-[#D4AF37] text-white font-bold py-4 rounded-2xl transition-all shadow-lg flex justify-between items-center px-6 group">
                      <span className="tracking-widest uppercase">{b}</span>
                      <i className="fa-solid fa-arrow-right opacity-0 group-hover:opacity-100 transition-opacity"></i>
                    </button>
                  ))
                )}
              </div>
           </div>
        </div>
      )}
      
      <header className="max-w-7xl mx-auto mb-10 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 px-4">
        <div>
          <h1 className="text-3xl font-black tracking-tighter flex items-center gap-3">
            <span className="bg-[#D4AF37] text-black px-3 py-1 rounded-lg">TRUST</span> 收銀與派單系統
          </h1>
          <div className="mt-3 flex items-center gap-3">
            <span className="bg-blue-600/20 border border-blue-500/50 text-blue-400 px-3 py-1 rounded-md text-xs font-bold uppercase tracking-widest">
              <i className="fa-solid fa-location-dot mr-1"></i> {currentBranch || '未選門市'}
            </span>
            {(currentUserRole === 'admin' || (currentUserRole === 'manager' && currentUserBranch === 'ALL')) && (
              <button onClick={() => setShowBranchModal(true)} className="text-[10px] text-gray-500 hover:text-white underline underline-offset-2 transition-colors">
                切換門市
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-4">
           <button onClick={handleSignOut} className="text-gray-400 hover:text-white bg-white/5 hover:bg-red-500/20 hover:border-red-500/50 border border-white/10 px-4 py-3 rounded-xl text-xs font-bold transition-all uppercase tracking-widest flex items-center gap-2">
              <i className="fa-solid fa-power-off"></i> 安全登出
           </button>

           <button onClick={() => { setCustomTopUpDate(''); setShowTopUpModal(true); }} className="bg-green-600 hover:bg-green-500 text-white px-6 py-3 rounded-xl font-bold transition flex items-center gap-2 shadow-lg shadow-green-900/50">
             <i className="fa-solid fa-hand-holding-dollar"></i> 客席增值 / 售票
           </button>
        </div>
      </header>

      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        <div className="lg:col-span-4 space-y-8">
          <div className="bg-[#121212] p-8 rounded-[40px] border border-white/5 shadow-2xl">
            <h3 className="text-xs font-black text-[#D4AF37] uppercase tracking-widest mb-6 italic">Quick Check-in (掃碼/路過)</h3>
            <div className="space-y-4">
                <input 
                    type="tel" 
                    value={phone} 
                    onChange={e => setPhone(e.target.value)}
                    onKeyDown={handleKeyDown}
                    inputMode="none" 
                    className="w-full bg-black border border-white/10 p-4 rounded-2xl text-xl font-bold text-white outline-none focus:border-[#D4AF37] placeholder:text-gray-700"
                    placeholder="請輸入電話..."
                />
                
                <div className="grid grid-cols-3 gap-2">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 'C', 0].map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleKeypadPress(key, phone, setPhone)}
                      className="bg-white/5 hover:bg-[#D4AF37] hover:text-black text-gray-300 font-bold py-3 rounded-xl transition-colors text-lg shadow-inner border border-white/5 active:scale-95"
                    >
                      {key === 'C' ? <i className="fa-solid fa-delete-left text-red-400"></i> : key}
                    </button>
                  ))}
                  <button onClick={() => handleCheckIn(phone)} className="bg-[#D4AF37] text-black font-black py-3 rounded-xl transition-all shadow-xl active:scale-95">
                    GO <i className="fa-solid fa-arrow-right ml-1"></i>
                  </button>
                </div>
                
                <button
                  type="button"
                  onClick={() => handleCheckIn(null, null, true)}
                  className="w-full mt-2 bg-transparent border border-dashed border-white/20 hover:border-[#D4AF37]/50 hover:text-[#D4AF37] text-gray-500 py-3.5 rounded-xl text-xs font-bold tracking-widest transition-colors"
                >
                  <i className="fa-solid fa-user-ninja mr-2"></i> 不留電話，直接安排入座
                </button>
                        
                <div className="grid grid-cols-2 gap-3 pt-2">
                  <button 
                    type="button" 
                    onClick={() => openSmartSelector('stylist', '選擇髮型師', setWalkInStylist)} 
                    className="w-full bg-black border border-white/10 hover:border-[#D4AF37] p-3 rounded-xl text-sm font-bold text-left outline-none transition-colors overflow-hidden text-ellipsis whitespace-nowrap"
                  >
                    {walkInStylist ? <span className="text-[#D4AF37]">{walkInStylist}</span> : <span className="text-gray-500">👤 選擇髮型師</span>}
                  </button>
                  <button 
                    type="button" 
                    onClick={() => { setServiceFilterTab('全部'); openSmartSelector('service', '選擇服務項目', (val) => setWalkInService(val.name)); }} 
                    className="w-full bg-black border border-white/10 hover:border-[#D4AF37] p-3 rounded-xl text-sm font-bold text-left outline-none transition-colors overflow-hidden text-ellipsis whitespace-nowrap"
                  >
                    {walkInService ? <span className="text-[#D4AF37]">{walkInService}</span> : <span className="text-gray-500">💆 選擇項目</span>}
                  </button>
                </div>
            </div>
          </div>

          <div className="space-y-4">
            <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest px-4">本門市今日預約客</h3>
            {displayAppointments.length === 0 ? (
                <div className="p-8 text-center text-gray-700 border border-dashed border-white/5 rounded-[32px]">目前無待報到預約</div>
            ) : displayAppointments.map(app => (
                <div key={app.id} onClick={() => handleCheckIn(app.phoneNumber, app)} className="bg-[#121212]/50 p-6 rounded-[32px] border border-white/5 flex justify-between items-center cursor-pointer hover:border-[#D4AF37]/50 transition group">
                   <div>
                     <p className="text-white font-bold">{app.phoneNumber}</p>
                     <p className="text-[10px] text-gray-500 font-bold uppercase mt-1">
                       <i className="fa-regular fa-clock mr-1"></i>{app.time} | {app.stylist} | {app.service}
                     </p>
                   </div>
                   <div className="bg-white/5 w-8 h-8 rounded-full flex items-center justify-center group-hover:bg-[#D4AF37] group-hover:text-black transition-colors">
                     <i className="fa-solid fa-arrow-right"></i>
                   </div>
                </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-6">
          <h3 className="text-xs font-black text-[#D4AF37] uppercase tracking-widest px-4">本門市現場動態 (Now Serving)</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {displaySessions.map(session => (
              <div key={session.id} className="bg-[#121212] rounded-[40px] p-8 border border-white/5 relative group overflow-hidden flex flex-col justify-between min-h-[250px]">
                
                <div className="absolute top-0 right-0 p-6 text-white/5 text-5xl z-0 pointer-events-none transition-colors">
                  <i className="fa-solid fa-scissors"></i>
                </div>

                <div className="absolute top-5 right-5 z-10">
                  <button 
                    onClick={() => cancelSession(session.id)}
                    className="w-10 h-10 rounded-full bg-red-900/30 text-red-500 border border-red-500/30 hover:bg-red-500 hover:text-white transition-all flex items-center justify-center opacity-0 group-hover:opacity-100 shadow-lg"
                    title="強制取消並釋放資源"
                  >
                    <i className="fa-solid fa-xmark text-lg"></i>
                  </button>
                </div>
                
                <div className="relative z-10">
                  <p className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest mb-2">Customer</p>
                  <h4 className="text-3xl font-black text-white tracking-tighter mb-6">{session.phoneNumber}</h4>

                  <div className="grid grid-cols-2 gap-4 mb-6">
                    <div>
                      <p className="text-[10px] text-gray-600 font-bold uppercase mb-1">Stylist</p>
                      <p className="text-sm font-bold text-gray-300 italic">{session.stylist}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-gray-600 font-bold uppercase mb-1">Service</p>
                      <p className="text-sm font-bold text-gray-300">{session.service}</p>
                    </div>
                  </div>
                </div>

                <button 
                  onClick={() => openCheckout(session)}
                  className="relative z-10 w-full bg-[#D4AF37]/10 border border-[#D4AF37]/30 text-[#D4AF37] font-black py-4 rounded-2xl text-[10px] uppercase tracking-[0.3em] hover:bg-[#D4AF37] hover:text-black transition-all"
                >
                  服務完成 ‧ 進入購物車結帳
                </button>
              </div>
            ))}
            
            {displaySessions.length === 0 && (
                <div className="col-span-2 py-32 text-center text-gray-800 font-black italic text-3xl uppercase tracking-tighter border border-dashed border-white/5 rounded-[40px]">
                    No Active Customers.
                </div>
            )}
          </div>

          <div className="mt-12 pt-8 border-t border-white/5">
            <h3 className="text-[10px] font-bold text-gray-600 uppercase tracking-[0.4em] mb-6">本門市人員負荷 (Stylist Load)</h3>
            <div className="flex flex-wrap gap-4">
               {displayStaff.length === 0 && (
                 <p className="text-xs text-gray-500">此門市尚無排班設計師。</p>
               )}
               {displayStaff.map(name => {
                 const count = displaySessions.filter(s => s.stylist === name).length;
                 return (
                   <div key={name} className={`px-6 py-3 rounded-full border flex items-center gap-3 ${count > 0 ? 'border-[#D4AF37]/30 bg-[#D4AF37]/5 text-white' : 'border-white/5 text-gray-600 transition-all'}`}>
                      <span className={`w-2 h-2 rounded-full shadow-lg ${count >= 2 ? 'bg-red-500 shadow-red-500/50' : count === 1 ? 'bg-yellow-500 shadow-yellow-500/50' : 'bg-green-500 shadow-green-500/50'}`}></span>
                      <span className="text-sm font-black italic">{name}</span>
                      <span className="text-xs font-mono font-bold opacity-50">({count})</span>
                   </div>
                 );
               })}
            </div>
          </div>
        </div>
      </div>

      {showTopUpModal && (
        <div className="fixed inset-0 bg-black/90 z-[60] flex items-center justify-center p-4 md:p-6 backdrop-blur-sm">
          <div className="bg-[#121212] w-full max-w-lg max-h-[90vh] overflow-y-auto custom-scrollbar rounded-[40px] p-6 md:p-10 border border-[#D4AF37]/30 shadow-[0_0_50px_rgba(212,175,55,0.15)] relative">
            <button onClick={() => {setShowTopUpModal(false); setTopUpUser(null); setTopUpPhone('+852'); setCustomTopUpDate('');}} className="absolute top-6 right-6 text-gray-500 hover:text-white"><i className="fa-solid fa-xmark text-xl"></i></button>
            <h2 className="text-2xl font-black text-white italic mb-6">Store Action <span className="text-xs text-[#D4AF37] ml-2 not-italic">@{currentBranch}</span></h2>
            
            <div className="flex gap-2 mb-6">
              <div 
                onClick={() => openNumpad('搜尋客人電話', topUpPhone, setTopUpPhone, true)}
                className="flex-1 bg-black border border-white/10 p-4 rounded-2xl text-white cursor-pointer flex items-center font-bold"
              >
                {topUpPhone || <span className="text-gray-600 font-normal">點擊輸入電話...</span>}
              </div>
              <button onClick={searchTopUpUser} className="bg-white/10 hover:bg-white/20 text-white px-6 rounded-2xl font-bold transition">搜尋</button>
            </div>

            {topUpUser && (
              <form onSubmit={handleStoreAction} className="space-y-6 border-t border-white/10 pt-6 animate-fade-in">
                
                <div className="flex gap-2 p-1 bg-black rounded-2xl border border-white/5">
                  <button type="button" onClick={() => setTopUpTab('tdollar')} className={`flex-1 py-3 rounded-xl text-[10px] font-bold transition-colors ${topUpTab === 'tdollar' ? 'bg-[#D4AF37] text-black' : 'text-gray-500 hover:text-white'}`}>💰 儲值餘額</button>
                  <button type="button" onClick={() => setTopUpTab('package')} className={`flex-1 py-3 rounded-xl text-[10px] font-bold transition-colors ${topUpTab === 'package' ? 'bg-purple-500 text-white' : 'text-gray-500 hover:text-white'}`}>🎫 售賣套票</button>
                  {currentUserRole === 'admin' && (
                    <button type="button" onClick={() => setTopUpTab('admin_adjust_pkg')} className={`flex-1 py-3 rounded-xl text-[10px] font-bold transition-colors ${topUpTab === 'admin_adjust_pkg' ? 'bg-blue-600 text-white' : 'text-gray-500 hover:text-white'}`}>🔧 修正次數</button>
                  )}
                </div>

                <div className="bg-white/5 p-4 rounded-2xl flex flex-col gap-3">
                   <div className="flex justify-between items-start">
                     <div>
                       <p className="text-white font-bold text-lg flex items-center gap-2">
                         {topUpUser.name || topUpUser.phoneNumber}
                         {topUpUser.branch && topUpUser.branch !== 'ALL' && (
                           <span className="text-[9px] bg-green-500/20 text-green-400 border border-green-500/30 px-1.5 py-0.5 rounded uppercase tracking-widest">
                             {topUpUser.branch} 開戶
                           </span>
                         )}
                       </p>
                       <p className="text-[10px] text-gray-400 mt-1">目前等級: <span className="text-[#D4AF37] font-bold">{topUpUser.tier || '基本會員 (Basic)'}</span></p>
                     </div>
                     <div className="text-right">
                       <p className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest">💰 現金餘額</p>
                       <p className="text-2xl text-[#D4AF37] font-black">${topUpUser.tDollarBalance || 0}</p>
                     </div>
                   </div>
                   
                   {topUpUser.packageBalances && Object.keys(topUpUser.packageBalances).length > 0 && (
                     <div className="border-t border-white/10 pt-3 mt-1">
                       <div className="flex justify-between items-center mb-2">
                           <p className="text-[10px] text-purple-400 font-bold uppercase tracking-widest">🎫 已持有的套票 (獨立扣次)</p>
                           <button 
                             type="button" 
                             onClick={() => fetchPackageHistory(topUpUser.id)} 
                             className="text-[10px] bg-purple-500/20 hover:bg-purple-500/40 text-purple-300 border border-purple-500/30 px-3 py-1 rounded-full transition-colors flex items-center gap-1 font-bold shrink-0"
                           >
                             📜 查閱核銷紀錄
                           </button>
                       </div>
                       <div className="flex flex-wrap gap-2">
                         {Object.entries(topUpUser.packageBalances).map(([pkgName, grids]) => (
                           grids > 0 && (
                             <span key={pkgName} className="bg-purple-500/20 border border-purple-500/30 text-purple-300 text-[10px] px-2 py-1 rounded font-bold">
                               {pkgName}: 剩餘 {grids} 次
                             </span>
                           )
                         ))}
                       </div>
                     </div>
                   )}
                </div>

                {topUpTab === 'tdollar' && (
                  <div className="space-y-2 animate-fade-in">
                    <label className="text-[10px] font-bold text-[#D4AF37] uppercase tracking-widest ml-1">
                      充值金額 (HKD) - 1:1 兌換 T-Dollar（每 ${globalSettings.dollarsPerPoint || 100} 贈 1 分）
                    </label>
                    <div className="flex gap-2 mb-2">
                      {[1000, 3000, 5000].map(amt => (
                        <button key={amt} type="button" onClick={() => setTopUpForm({...topUpForm, amount: amt})} className="flex-1 bg-white/5 hover:bg-white/10 border border-white/10 py-2 rounded-xl text-white text-xs font-bold transition">${amt}</button>
                      ))}
                    </div>
                    <div 
                      onClick={() => openNumpad('輸入充值金額 (HKD)', topUpForm.amount, val => setTopUpForm({...topUpForm, amount: val}))}
                      className="w-full bg-black border border-[#D4AF37]/50 p-4 rounded-2xl text-white cursor-pointer flex items-center h-[58px] font-bold"
                    >
                      {topUpForm.amount ? `$ ${topUpForm.amount}` : <span className="text-gray-600 font-normal">點擊輸入金額...</span>}
                    </div>
                  </div>
                )}

                {topUpTab === 'package' && (
                  <div className="space-y-2 animate-fade-in">
                    <label className="text-[10px] font-bold text-purple-400 uppercase tracking-widest ml-1">選擇套票方案</label>
                    <select required value={topUpForm.packageId} onChange={e => setTopUpForm({...topUpForm, packageId: e.target.value})} className="w-full bg-black border border-purple-500/50 p-4 rounded-2xl text-white outline-none focus:border-purple-400">
                      <option value="">請選擇...</option>
                      {displayPackages.map(p => <option key={p.id} value={p.id}>{p.name} - ${p.price} ({p.quantity}格)</option>)}
                    </select>
                  </div>
                )}

                {topUpTab === 'admin_adjust_pkg' && (
                   <div className="bg-blue-900/20 p-4 rounded-2xl border border-blue-500/30 animate-fade-in">
                      <p className="text-xs text-blue-300 font-bold mb-4">⚠️ 此功能僅供老闆將舊客人的套票轉移至新系統使用，操作不會產生任何財務流水或業績。</p>
                      <div className="space-y-3">
                        <div>
                          <label className="text-[10px] font-bold text-blue-400 uppercase tracking-widest ml-1">選擇要修正的套票</label>
                          <select required value={topUpForm.packageId} onChange={e => setTopUpForm({...topUpForm, packageId: e.target.value})} className="w-full bg-black border border-blue-500/50 p-3 rounded-xl text-white outline-none focus:border-blue-400 mt-1">
                            <option value="">請選擇...</option>
                            {displayPackages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold text-blue-400 uppercase tracking-widest ml-1">設定剩餘總次數</label>
                          <input type="number" required value={topUpForm.amount} onChange={e => setTopUpForm({...topUpForm, amount: e.target.value})} className="w-full bg-black border border-blue-500/50 p-3 rounded-xl text-white outline-none focus:border-blue-400 mt-1" placeholder="例如：4" />
                        </div>
                      </div>
                   </div>
                )}

                {(topUpTab === 'tdollar' || topUpTab === 'package') ? (
                  <>
                    <div className="space-y-2 animate-fade-in">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">收款方式</label>
                      <select value={topUpForm.paymentMethod} onChange={e => setTopUpForm({...topUpForm, paymentMethod: e.target.value})} className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37]">
                        <option value="Cash">現金 (Cash)</option>
                        <option value="Credit Card">信用卡 (Visa/Master)</option>
                        <option value="PayMe">PayMe</option>
                        <option value="FPS">轉數快 (FPS)</option>
                        <option value="Alipay">支付寶 (Alipay)</option>
                      </select>
                    </div>

                    {/* 新增：增值／售賣套票自訂補單日期 */}
                    <div className="bg-[#1a1a1a] p-4 rounded-2xl border border-white/5 shadow-inner animate-fade-in">
                      <label className="text-[10px] text-gray-400 uppercase tracking-widest font-bold flex items-center gap-2 mb-2">
                        <i className="fa-regular fa-calendar-days text-[#D4AF37]"></i> 自訂增值/售票日期 (若為補單請選擇，否則留空即為今日)
                      </label>
                      <input 
                        type="date" 
                        value={customTopUpDate} 
                        onChange={e => setCustomTopUpDate(e.target.value)}
                        className="w-full bg-black border border-white/10 p-3 rounded-lg text-white text-sm outline-none focus:border-[#D4AF37] transition-colors" 
                      />
                    </div>

                    <button type="submit" className={`w-full font-black py-4 rounded-2xl uppercase tracking-widest text-xs hover:scale-105 transition-all shadow-xl animate-fade-in ${topUpTab === 'tdollar' ? 'bg-[#D4AF37] text-black' : 'bg-purple-500 text-white hover:bg-purple-400'}`}>
                      {customTopUpDate ? `確認補單收款 (${customTopUpDate})` : '確認收款並存入系統'}
                    </button>
                  </>
                ) : (
                  <button type="submit" className="w-full font-black py-4 rounded-2xl uppercase tracking-widest text-xs hover:scale-105 transition-all shadow-xl bg-blue-600 text-white animate-fade-in">
                     確認修正 (不計入營收)
                  </button>
                )}
              </form>
            )}
          </div>
        </div>
      )}

      {historyModal.isOpen && (
        <div className="fixed inset-0 bg-black/95 z-[70] flex items-center justify-center p-6 backdrop-blur-md">
          <div className="bg-[#121212] w-full max-w-lg max-h-[80vh] overflow-y-auto custom-scrollbar rounded-[40px] p-8 border border-purple-500/50 shadow-[0_0_50px_rgba(168,85,247,0.15)] relative animate-fade-in">
            <button onClick={() => setHistoryModal({ isOpen: false, logs: [], loading: false })} className="absolute top-6 right-6 text-gray-500 hover:text-white">
              <i className="fa-solid fa-xmark text-xl"></i>
            </button>
            <h3 className="text-xl font-black text-white italic mb-2">Package <span className="text-purple-400">History</span></h3>
            <p className="text-[10px] text-gray-400 uppercase tracking-widest mb-6">套票核銷扣次紀錄</p>

            {historyModal.loading ? (
              <div className="py-10 text-center text-purple-400 font-bold text-sm">載入紀錄中...</div>
            ) : historyModal.logs.length === 0 ? (
              <div className="py-10 text-center text-gray-600 font-bold text-sm border border-dashed border-white/5 rounded-2xl">尚無核銷紀錄</div>
            ) : (
              <div className="space-y-3">
                {historyModal.logs.map(log => (
                  <div key={log.id} className="bg-black p-4 rounded-2xl border border-white/10 flex justify-between items-center group hover:border-purple-500/50 transition-colors">
                    <div>
                      <p className="text-sm font-bold text-white mb-1">{log.packageName}</p>
                      <p className="text-[10px] text-gray-500 font-mono flex items-center gap-2">
                        <span><i className="fa-solid fa-clock text-purple-900 mr-1"></i>{new Date(log.timestamp).toLocaleString('zh-HK')}</span>
                        <span><i className="fa-solid fa-scissors text-purple-900 mr-1"></i>{log.stylist}</span>
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="bg-red-500/20 text-red-400 px-3 py-1 rounded-lg font-black font-mono text-sm border border-red-500/20">
                        -{log.deductedGrids} 次
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {checkoutSession && (
        <div className="fixed inset-0 bg-black/95 z-50 flex items-center justify-center p-6 backdrop-blur-md overflow-y-auto">
          <div className="bg-[#121212] w-full max-w-lg rounded-[40px] p-8 border border-[#D4AF37]/30 shadow-[0_0_50px_rgba(212,175,55,0.15)] relative my-8">
            <button onClick={() => setCheckoutSession(null)} className="absolute top-6 right-6 text-gray-500 hover:text-white">
              <i className="fa-solid fa-xmark text-xl"></i>
            </button>
            
            <h3 className="text-2xl font-black text-white italic mb-6">Cart Checkout <span className="text-xs text-[#D4AF37] ml-2 not-italic">@{currentBranch}</span></h3>
            
            <div className="bg-black p-4 rounded-2xl border border-[#D4AF37]/30 mb-6 flex flex-col gap-3">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-[10px] text-gray-500 font-bold uppercase mb-1">Customer</p>
                  <p className="text-lg font-bold text-white flex items-center gap-2">
                    {checkoutSession.customerName ? checkoutSession.customerName : checkoutSession.phoneNumber}
                    {checkoutSession.customerBranch && checkoutSession.customerBranch !== 'ALL' && (
                      <span className="text-[9px] bg-green-500/20 text-green-400 border border-green-500/30 px-1.5 py-0.5 rounded uppercase tracking-widest font-bold">
                        {checkoutSession.customerBranch} 開戶
                      </span>
                    )}
                  </p>
                  {checkoutSession.customerName && (
                    <p className="text-[10px] text-gray-500 mt-1 font-mono">{checkoutSession.phoneNumber}</p>
                  )}
                  <div className="mt-2">
                    <span className="text-[10px] bg-[#D4AF37]/20 text-[#D4AF37] px-2 py-1 rounded-md font-bold uppercase tracking-widest mr-2">
                      {checkoutSession.tier}
                    </span>
                    {checkoutSession.discountRate < 1 && (
                      <span className="text-xs text-green-400 font-bold">{checkoutSession.discountRate * 10} 折優惠</span>
                    )}
                  </div>
                </div>
                
                <div className="text-right">
                  <p className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest mb-1">💰 T-Dollar 餘額</p>
                  <p className="text-2xl font-black text-[#D4AF37]">${checkoutSession.balance}</p>
                  <p className="text-[10px] text-blue-400 mt-1 font-bold">🎁 T-Point: {checkoutSession.points || 0}</p>
                </div>
              </div>

              {checkoutSession.packageBalances && Object.keys(checkoutSession.packageBalances).length > 0 && (
                <div className="pt-3 border-t border-white/10 mt-1">
                  <p className="text-[10px] text-purple-400 font-bold uppercase tracking-widest mb-2">🎫 可扣抵套票 (獨立扣次)</p>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(checkoutSession.packageBalances).map(([pkgName, grids]) => (
                      grids > 0 && (
                        <span key={pkgName} className="bg-purple-500/20 border border-purple-500/30 text-purple-300 text-[10px] px-2 py-1 rounded font-bold">
                          {pkgName}: 剩餘 {grids} 次
                        </span>
                      )
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-3 mb-6 bg-white/5 p-4 rounded-2xl border border-white/5">
               <h4 className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mb-2 border-b border-white/10 pb-2">
                 已加入的消費清單 ({cart.length})
               </h4>
               
               {cart.length === 0 && <p className="text-sm text-gray-500 text-center py-4">購物車為空</p>}
               
               {cart.map(item => (
                 <div key={item.id} className="flex justify-between items-center bg-black p-3 rounded-xl border border-white/5 group">
                   <div>
                     <p className="text-sm font-bold text-white leading-tight">{item.name}</p>
                     <div className="flex items-center gap-2 mt-1">
                       <span className="text-[10px] text-gray-500 italic"><i className="fa-solid fa-scissors mr-1"></i>{item.stylist}</span>
                       {item.type === 'deduct' && <span className="text-[8px] bg-purple-500/20 text-purple-400 px-1.5 rounded uppercase">扣抵套票</span>}
                       {item.type === 'assistant' && <span className="text-[8px] bg-green-500/20 text-green-400 px-1.5 rounded uppercase font-bold tracking-widest">助手獎金</span>}
                     </div>
                   </div>
                   <div className="flex items-center gap-4">
                     {item.type === 'assistant' ? (
                        <div className="text-right">
                          <p className="text-green-400 font-bold">+${item.bonus}</p>
                          <p className="text-[8px] text-gray-500">店家發放 (不計客單)</p>
                        </div>
                     ) : item.type === 'pay' ? (
                        <div 
                          onClick={() => openNumpad(`修改金額 - ${item.name}`, item.finalPrice, val => updateCartItemPrice(item.id, Number(val)))}
                          className="flex items-center justify-end gap-1 cursor-pointer hover:bg-white/5 p-1 rounded-lg transition-colors border-b border-dashed border-[#D4AF37]/50"
                          title="點擊修改金額給予額外折扣"
                        >
                          <span className="text-[#D4AF37] font-bold">$</span>
                          <span className="text-[#D4AF37] font-bold text-lg">{item.finalPrice}</span>
                        </div>
                     ) : (
                        <p className="text-purple-400 font-bold">-{item.grids} 格</p>
                     )}
                     <button type="button" onClick={() => removeFromCart(item.id)} className="w-8 h-8 rounded-full bg-red-900/30 text-red-500 hover:bg-red-500 hover:text-white transition-colors flex justify-center items-center ml-2">
                       <i className="fa-solid fa-trash text-xs"></i>
                     </button>
                   </div>
                 </div>
               ))}
               
               <div className="pt-4 border-t border-white/10 flex flex-col gap-3">
                 {checkoutSession.userId && (checkoutSession.points || 0) > 0 && cart.filter(i => i.type === 'pay').length > 0 && (
                   <div className="flex justify-between items-center bg-blue-900/20 p-3 rounded-xl border border-blue-500/30">
                     <div>
                       <span className="text-xs text-blue-400 font-bold block mb-1">💎 使用 T-Point 折抵</span>
                       <span className="text-[9px] text-gray-500 block">匯率: 1分 = $1 (最多折抵 ${Math.min(checkoutSession.points, cart.filter(i => i.type === 'pay').reduce((a, b) => a + b.finalPrice, 0))})</span>
                     </div>
                     <input 
                       type="number" 
                       value={usePoints} 
                       onChange={e => setUsePoints(e.target.value)}
                       placeholder="輸入分數"
                       className="bg-black border border-blue-500/50 rounded-lg w-24 p-2 text-center text-white outline-none focus:border-blue-400"
                     />
                   </div>
                 )}
                 
                 {checkoutSession.userId && cart.filter(i => i.type === 'pay').length > 0 && (
                   <div className="flex justify-between items-center bg-[#1a1a1a] p-2 rounded-xl border border-white/10">
                     <button type="button" onClick={() => setCheckoutPaymentMethod('t_dollar')} className={`flex-1 py-2 rounded-lg text-xs font-bold transition-colors ${checkoutPaymentMethod === 't_dollar' ? 'bg-[#D4AF37] text-black' : 'text-gray-500'}`}>T-Dollar 餘額扣帳</button>
                     <button type="button" onClick={() => setCheckoutPaymentMethod('cash')} className={`flex-1 py-2 rounded-lg text-xs font-bold transition-colors ${checkoutPaymentMethod === 'cash' ? 'bg-green-600 text-white' : 'text-gray-500'}`}>現金 / 刷卡結帳</button>
                   </div>
                 )}

                 <div className="flex justify-between items-end mt-2">
                    <div className="text-right w-full">
                      <p className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest mb-1">
                         實付總額 ({checkoutPaymentMethod === 'cash' ? 'Cash / Card' : 'T-Dollar'})
                      </p>
                      <p className="text-3xl font-black text-white">
                        ${Math.max(0, cart.filter(i => i.type === 'pay').reduce((a, b) => a + b.finalPrice, 0) - (Number(usePoints) || 0))}
                      </p>
                    </div>
                 </div>
               </div>
            </div>

            <div className="bg-black border border-dashed border-gray-700 p-4 rounded-2xl mb-6">
              <div className="flex justify-between items-center mb-3">
                <h4 className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">➕ 加購與自選項目</h4>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setAddItemMode('pay')} className={`px-4 py-1.5 rounded-lg text-[10px] font-bold transition-colors ${addItemMode === 'pay' ? 'bg-white/20 text-white' : 'text-gray-500 hover:bg-white/5'}`}>💰 收費項目</button>
                  {checkoutSession.userId && (
                    <button type="button" onClick={() => setAddItemMode('deduct')} className={`px-4 py-1.5 rounded-lg text-[10px] font-bold transition-colors ${addItemMode === 'deduct' ? 'bg-purple-500/30 text-purple-300' : 'text-gray-500 hover:bg-white/5'}`}>🎫 扣抵套票</button>
                  )}
                  <button type="button" onClick={() => setAddItemMode('assistant')} className={`px-4 py-1.5 rounded-lg text-[10px] font-bold transition-colors ${addItemMode === 'assistant' ? 'bg-green-500/30 text-green-300' : 'text-gray-500 hover:bg-white/5'}`}>🤝 助手獎金</button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 mb-3">
                {addItemMode === 'assistant' ? (
                   <button 
                     type="button" 
                     onClick={() => {
                        openSmartSelector('stylist', '選擇助手', (stylistName) => {
                           openNumpad(`輸入 ${stylistName} 的獎金`, '', (amt) => {
                              const bonus = Number(amt);
                              if(bonus > 0) {
                                  setCart(prev => [...prev, { id: Date.now().toString(), type: 'assistant', name: '助手服務', stylist: stylistName, finalPrice: 0, bonus: bonus }]);
                                  toast.success(`✅ 已加入助手獎金：${stylistName} $${bonus}`);
                                  setAddItemMode('pay'); 
                              }
                           })
                        });
                     }}
                     className="col-span-2 w-full bg-[#121212] border border-green-500/30 hover:border-green-400 p-4 rounded-xl text-sm font-bold text-left outline-none transition-colors text-green-400 flex justify-between items-center shadow-inner"
                   >
                     ➕ 點擊選擇助手並輸入手動獎金...
                     <i className="fa-solid fa-chevron-right text-green-600"></i>
                   </button>
                ) : (
                  <>
                    <button 
                      type="button" 
                      onClick={() => {
                        setServiceFilterTab('全部');
                        openSmartSelector(addItemMode === 'pay' ? 'service' : 'package_deduct', addItemMode === 'pay' ? '選擇服務項目' : '選擇扣除套票', (val) => {
                          if (addItemMode === 'pay') handleQuickAddService(val.name, val.price);
                          else handleQuickAddDeduct(val);
                        });
                      }}
                      className="col-span-2 w-full bg-[#121212] border border-white/10 hover:border-[#D4AF37] p-4 rounded-xl text-sm font-bold text-left outline-none transition-colors text-gray-400 flex justify-between items-center"
                    >
                      {addItemMode === 'pay' ? '➕ 點擊選擇加購項目/套票...' : '🎫 點擊選擇扣除套票...'}
                      <i className="fa-solid fa-chevron-right text-gray-600"></i>
                    </button>
                    
                    <button 
                      type="button" 
                      onClick={() => openSmartSelector('stylist', '指定髮型師', setNewItemStylist)}
                      className="col-span-2 w-full bg-[#121212] border border-white/10 hover:border-[#D4AF37] p-4 rounded-xl text-sm font-bold text-left outline-none transition-colors text-gray-400 flex justify-between items-center"
                    >
                      {newItemStylist ? <span className="text-white">負責人: {newItemStylist}</span> : <span>選擇負責設計師 (預設: {checkoutSession.stylist})</span>}
                      <i className="fa-solid fa-chevron-right text-gray-600"></i>
                    </button>
                  </>
                )}
              </div>
            </div>

            <form onSubmit={processSettlement}>
              <div className="mb-6 bg-[#1a1a1a] p-4 rounded-xl border border-white/5 shadow-inner">
                <label className="text-[10px] text-gray-400 uppercase tracking-widest font-bold flex items-center gap-2 mb-2">
                  <i className="fa-regular fa-calendar-days text-[#D4AF37]"></i> 自訂結帳日期 (若為補單請選擇)
                </label>
                <input 
                  type="date" 
                  value={customHistoryDate} 
                  onChange={e => setCustomHistoryDate(e.target.value)}
                  className="w-full bg-black border border-white/10 p-3 rounded-lg text-white text-sm outline-none focus:border-[#D4AF37] transition-colors" 
                />
              </div>

              {!checkoutSession.userId && <p className="text-[10px] text-red-400 text-center mb-3 bg-red-500/10 py-1.5 rounded-lg font-bold">此客為非會員(Walk-in)，請向客人收取現金或刷卡</p>}
              
              <button type="submit" disabled={isProcessing || cart.length === 0} className={`w-full font-black py-4 rounded-2xl uppercase tracking-widest text-sm transition-all shadow-xl bg-[#D4AF37] text-black hover:scale-105 disabled:opacity-30 disabled:hover:scale-100`}>
                {isProcessing ? "Processing..." : (customHistoryDate ? "補單結帳並分發業績" : "確認綜合結帳")}
              </button>
            </form>

          </div>
        </div>
      )}

      <style jsx>{`
        .animate-fade-in { animation: fadeIn 0.2s ease-out; }
        .animate-slide-up { animation: slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes slideUp { from { opacity: 0; transform: translateY(100%); } to { opacity: 1; transform: translateY(0); } }
        .custom-scrollbar::-webkit-scrollbar { width: 6px; height: 6px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #333; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #D4AF37; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
}
